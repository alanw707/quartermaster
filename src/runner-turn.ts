import { snapshotRead } from "./tools/compact.ts";
import { runAgentLoop, runAgentLoopContinue, type AgentContext, type AgentMessage, type StreamFn } from "@mariozechner/pi-agent-core";
import { type Message } from "@mariozechner/pi-ai";
import { storingFor } from "./context/output-store.ts";
import { preview } from "./context/preview.ts";
import { specText } from "./model-roles.ts";
import { notSentForBudget } from "./request-gate.ts";
import { type ThinkingSetting } from "./settings.ts";
import { textOf } from "./message-text.ts";
import type { ChatImage } from "./chat-image.ts";
import type { WrittenByQuartermaster } from "./session-options.ts";
import { handoffTrigger } from "./handoff-settings.ts";
import { type QueuedMessage } from "./queue.ts";
import { warmShell } from "./shell-invocation.ts";
import { type RunnerContext } from "./runner-contract.ts";

/**
 * Run one turn that sends `prompts`, each recorded as a `user_message` with
 * its fields when the loop emits it. Returns false when the provider
 * reported an error. `marker`: a drafting turn, which Quartermaster writes.
 */
export async function run(this: RunnerContext, prompts: { text: string; fields: Record<string, unknown>; images?: ChatImage[] }[], marker?: WrittenByQuartermaster): Promise<boolean> {
  if (this.suggesting) await this.dropSuggestion();
  // The baseline (ticket 02): the required checks on the starting state, once, before the first turn.
  if (this.options.workerCancelled?.()) return false;
  // A new worktree's setup (`worktrees.setup`) first: a fresh worktree has no ignored files, such as `node_modules`.
  if (this.sessionChecks.setupPending) await this.sessionChecks.setup();
  if (this.options.workerCancelled?.()) return false;
  if (this.sessionChecks.baselinePending) await this.runChecks({ baselineOnly: true });
  if (this.options.workerCancelled?.()) return false;
  // A setup that failed is told to the model first, so it knows its checks have no baseline. Not in a drafting turn.
  const setup = marker ? undefined : this.sessionChecks.setupNotice();
  if (setup) prompts = [setup, ...prompts];
  // HEAD moved since the model was last told (ticket 04): recorded now, and sent first. Not in a drafting turn, which Quartermaster writes.
  const head = marker ? undefined : this.headMoved();
  // Check results not yet told (ticket 03): recorded now, and sent after any HEAD notice, before the rest.
  const report = marker ? undefined : this.sessionChecks.report();
  if (report) prompts = [report.prompt, ...prompts];
  // What the model is told about its workflow stage (milestone thirteen), before the rest: checks that failed, a gate rejected.
  const notices = marker ? [] : this.flow.takeNotices();
  if (notices.length > 0) prompts = [...notices.map((text) => ({ text, fields: { by: "quartermaster", notice: "workflow" } })), ...prompts];
  if (head) prompts = [head.prompt, ...prompts];
  // Sent as text parts, not bare strings, so their bytes stay the same once
  // the provider's cache marker moves on from them to a newer message.
  const messages: AgentMessage[] = prompts.map(({ text, images }) => ({
    role: "user",
    content: [...(text || !images?.length ? [{ type: "text" as const, text }] : []), ...(images ?? [])],
    timestamp: Date.now(),
  }));
  const context: AgentContext = { systemPrompt: this.systemPrompt, messages: this.messages, tools: this.tools };
  this.meter.startTurn(this.messages);
  this.warnings.startTurn();
  this.attempts.startStep();
  this.turns++;
  // Before anything else of the turn: every page watching the session learns a turn runs, whoever started it.
  this.emit({ type: "turn_started", turn: this.turns });
  if (head) this.emit({ type: "head_moved", ...head.moved, text: head.text });
  if (report) this.emit({ type: "checks_reported", verdict: report.reported, text: report.text });
  const controller = this.openTurn();
  let newMessages: AgentMessage[] = [];
  let budgetStopped = false;
  let left: QueuedMessage[] = [];
  // The turn's own state is closed in one place however the turn ends, a throw included: a turn that failed
  // never leaves `current` set, which would refuse every later model switch, check run and workflow command.
  try {
    // What each of the turn's user messages carries in its `user_message`, in order. Any later one carries nothing.
    this.recorder.begin(prompts.map(({ fields }) => fields), controller.signal);
    // Messages may be queued for this turn; not for a drafting turn, whose messages Quartermaster writes.
    if (!marker) this.queue.openForTurn();
    if (this.tools.some((tool) => tool.name === "shell")) warmShell(this.shell, this);

    // Milestone twelve, ticket 03: every request the loop sends is checked against the tree's budgets first,
    // here at the request boundary; a stop ends the turn with no request sent. It reads `this.connection` at each
    // call, so the requests a fallback continues the turn with (ADR-0026) are checked too.
    this.admission.startTurn();
    const stream: StreamFn = async (model, streamContext, streamOptions) => {
      if (!(await this.admission.admitRequest(streamOptions?.signal ?? controller.signal))) {
        budgetStopped = true;
        return notSentForBudget(model);
      }
      this.assertWorkerModel(this.connection);
      if (controller.signal.aborted || this.options.workerCancelled?.()) {
        this.admission.finishReservation(true);
        return notSentForBudget(model);
      }
      const reply = this.replyController = new AbortController();
      const signal = AbortSignal.any([streamOptions?.signal ?? controller.signal, reply.signal]);
      return this.connection.stream(model, streamContext, { ...streamOptions, signal });
    };
    const emit = this.recorder.handle;

    // Inside `within`, every request the turn sends is recorded in this session's record, and no other's.
    if (this.extensions.events.handles("turn_start")) await this.extensions.events.notify("turn_start", { turn: this.turns });
    this.fallbackNotes = [];
    // Read afresh for each run of the loop: a fallback changes the model mid-turn (ADR-0026).
    // A fallback may use different levels. Never carry a boost to another connection.
    const initialConnection = this.connection;
    const effort = () => this.connection === initialConnection ? report?.reported.boost?.to ?? this.thinking : this.thinking;
    const loopConfig = (): Parameters<typeof runAgentLoop>[2] => ({
      model: this.model,
      // Thinking, with a readable summary where the provider gives one (ADR-0017); only for a model that can.
      ...(this.model.reasoning && this.thinking !== "off" ? { reasoning: effort() as Exclude<ThinkingSetting, "off"> } : {}),
      convertToLlm: (messages) => messages as Message[],
      // Old tool outputs go as references, and older messages as a summary, by decisions recorded before the request (ADR-0020, ADR-0028).
      transformContext: async (sent) => this.maskOld(sent),
      // Hidden retries would send requests the record never sees (ADR-0003).
      maxRetries: 0,
      // For a provider that keys its prompt cache on it; the gateway decides whether to send it.
      sessionId: this.record.sessionId,
      // One tool at a time, so each call's record events sit together and in order. Pure lookups the
      // same reply asks for run ahead once the first is allowed; the loop still takes each in turn.
      toolExecution: "sequential",
      beforeToolCall: async ({ assistantMessage, toolCall, args }, signal) => {
        const blocked = await this.checkPermission(toolCall.id, toolCall.name, args, signal);
        if (!blocked) this.readAhead?.allowed(assistantMessage, toolCall.id, signal);
        return blocked;
      },
      // Extensions' `tool_result` handlers may change the result (ticket 03); then the full text is stored and
      // the preview rules choose what the model sees (milestone seven), before it is recorded.
      afterToolCall: async ({ toolCall, args, result, isError }) => {
        const changed = await this.changeResult(toolCall.id, toolCall.name, args, result, isError);
        const full = { content: changed?.content ?? result.content, details: result.details, isError: changed?.isError ?? isError };
        const store = storingFor(this.outputs(), { toolCallId: toolCall.id, toolName: toolCall.name });
        const shown = preview(full, { toolName: toolCall.name, args, cap: this.toolOutputCap, rules: this.previewRules, store });
        if (this.compact && !changed && !full.isError) {
          const details = result.details as { items?: { content: string }[] } | undefined;
          if (toolCall.name === "tasks" && details?.items) this.compact.rememberTasks(details.items);
          // `qm replay` adds the same footer from the record (context/replay.ts).
          const snapshot = snapshotRead({ toolName: toolCall.name, args, details: result.details, isError: false, changed: false,
            shown: textOf(shown.content), full: textOf(full.content), cap: this.toolOutputCap });
          if (snapshot) {
            this.compact.rememberRead((args as { path: string }).path, snapshot);
            return { ...shown, content: [{ type: "text", text: snapshot.text }], isError: false };
          }
        }
        return { ...shown, isError: full.isError };
      },
      // After Ctrl+C the turn ends once its tool calls have results: no further request is sent.
      // And a worker's limit, at the boundary it was reached by (ticket 04).
      shouldStopAfterTurn: () => controller.signal.aborted || this.stopAsked !== undefined,
      // Queued messages (ticket 05), each kind taken whole (Pi's mode `all`). Steers after a batch of
      // tool calls, none skipped; follow-ups once the loop would stop, with any steer that came too late.
      getSteeringMessages: async () => (controller.signal.aborted ? [] : this.takeSteering()),
      getFollowUpMessages: () => this.nextMessages(controller.signal),
    });
    const relay = this.options.liveLead;
    if (relay) {
      this.leadJobs = relay.reserved;
      this.inheritedJobs = relay.jobs.length;
      this.workerNotes.push(...relay.take());
      controller.signal.addEventListener("abort", relay.stop, { once: true });
      for (const job of relay.jobs) {
        const mirror = job.then(() => { this.workerNotes.push(...relay.take()); }).finally(() => {
          this.groups.delete(mirror);
          if (!--this.inheritedJobs) controller.signal.removeEventListener("abort", relay.stop);
        });
        this.groups.add(mirror);
      }
      messages.push(...await this.nextMessages(controller.signal));
    }
    if (!controller.signal.aborted) newMessages = await this.responses.within(() => runAgentLoop(messages, context, loopConfig(), emit, controller.signal, stream));
    // A rate limit or overload that outlasted the retries goes on with a listed fallback (ADR-0026), recorded as
    // `model_changed { reason: { kind: "fallback" } }` before the next request. The failed reply stays in the record;
    // Pi never sends a failed reply (transform-messages), so the loop goes on from the message before it.
    const autoTurn = this.objective !== undefined;
    const tried = [specText({ provider: this.connection.provider, model: this.model.id })];
    for (;;) {
      const last = newMessages.at(-1) as Message | undefined;
      if (this.recorder.redirected && !controller.signal.aborted && !this.admission.retryStopped) {
        this.recorder.redirected = false;
        this.recorder.ok = true;
        this.attempts.startStep();
        // The partial response stays in the local record. Never execute a
        // partially streamed tool call or send its arguments to the provider.
        const resumed = { ...context, messages: [...this.messages, ...newMessages.slice(0, -1)] };
        const more = await this.responses.within(() => runAgentLoopContinue(resumed, loopConfig(), emit, controller.signal, stream));
        newMessages = [...newMessages, ...more];
        continue;
      }
      if (this.admission.retryStopped || controller.signal.aborted || last?.role !== "assistant" || last.stopReason !== "error") break;
      const limit = this.attempts.limit();
      if (!limit) break;
      const needsImages = prompts.some(prompt => (prompt.images?.length ?? 0) > 0)
        || this.queue.items.some(item => (item.images?.length ?? 0) > 0 || item.image)
        || newMessages.some(m => m.role === "user" && Array.isArray(m.content) && m.content.some(part => part.type === "image"));
      if (!(await this.fallBack(limit, tried, [...this.messages, ...newMessages], autoTurn, needsImages))) break;
      this.recorder.ok = true;
      this.attempts.startStep();
      // Without the failed replies at its end (a chain of fallbacks leaves one each): the loop goes on from the message before them.
      const sent = [...this.messages, ...newMessages];
      while ((sent.at(-1) as Message | undefined)?.role === "assistant") sent.pop();
      const resumed: AgentContext = { systemPrompt: this.systemPrompt, messages: sent, tools: this.tools };
      const more = await this.responses.within(() => runAgentLoopContinue(resumed, loopConfig(), emit, controller.signal, stream));
      newMessages = [...newMessages, ...more];
    }
    // A stopped or failed chief cannot leave a worker writing into an ended session.
    if (this.groups.size) {
      if (this.inheritedJobs) this.options.liveLead?.stop();
      for (const worker of this.workers.list()) this.workers.cancel(worker.workerId);
      await Promise.all(this.groups);
    }
    if (this.bot?.name !== "quartermaster") this.workerNotes.length = 0;
  } finally {
    // Whatever is still queued goes back to the client: after Ctrl+C, or a turn that failed.
    delete this.options.liveLead;
    left = this.closeTurn();
  }
  const { ok, changedFiles } = this.recorder;
  const interrupted = controller.signal.aborted;
  this.interruptedLast = interrupted;

  this.messages.push(...newMessages);
  // Every response of the turn has been read for what it said about usage.
  await this.responses.settled();
  const usage = this.meter.endTurn();
  this.promptChangedAfterTurn = false;
  this.record.append("turn_usage", { ...usage, logicalTurn: this.turns });
  this.emit({ type: "turn_usage", usage, total: this.meter.total() });
  // Judged only here, once the turn has ended: never between its tool calls.
  // Not after a drafting turn, nor after Ctrl+C, which hands the prompt back.
  this.due = this.chatOnly || marker || interrupted ? undefined : handoffTrigger(this.handoffSettings, usage, this.settings.settings.contextCap);
  for (const warning of this.warnings.endTurn(usage, marker ? "drafting" : this.due ? "next" : undefined)) {
    this.record.append("warning", warning);
    this.emit({ type: "warning", warning });
  }
  // Extensions' `turn_end` handlers (ticket 03), before the turn is over: one may leave a message for the next turn.
  if (this.extensions.events.handles("turn_end")) {
    for (const { by, result } of await this.extensions.events.run("turn_end", () => ({ turn: this.turns, ok, interrupted }))) {
      this.sendMessage(by, result.message, { deliverAs: "nextTurn" });
    }
  }
  if (interrupted) {
    this.emit({ type: "interrupted", turn: this.turns, queue: left });
  } else if (this.admission.retryStopped) {
    this.emit({ type: "budget_stopped", text: "the turn stopped at the budget before retrying." });
  } else if (budgetStopped) {
    // Not a failure: the developer chose to stop at a budget; nothing was sent.
    this.emit({ type: "budget_stopped", text: "the turn stopped at the budget: no request was sent." });
  } else if (!ok) {
    const last = newMessages.at(-1) as Message | undefined;
    const notes = this.fallbackNotes.map((note) => ` ${note}.`).join("");
    this.emit({ type: "failure", text: `qm: ${this.attempts.explain(last?.role === "assistant" ? last : undefined)}${notes}` });
  }
  // Auto-verify (ticket 03): a turn that changed files is followed by the checks, still within the turn, so
  // nothing else starts meanwhile; Ctrl+C stops them. Not after Ctrl+C stopped the turn itself.
  if (changedFiles && this.pendingGate) this.flow.refreshGate();
  if (changedFiles && !interrupted && this.checks.length > 0) await this.runChecks({ afterTurn: true });
  // A stage the model claimed done (milestone thirteen): its checks judged now, still within the turn.
  if (!interrupted && !marker && this.flow.now?.status === "claimed") await this.flow.settleClaim();
  const returned = !interrupted && left.length > 0 ? { returned: left } : {};
  this.emit({ type: "turn_ended", turn: this.turns, ok, interrupted, ...returned });
  return ok;
}
