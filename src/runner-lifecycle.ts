import { type Message } from "@mariozechner/pi-ai";
import { type SessionEvent } from "./record.ts";
import { unmarkRunning } from "./running-mark.ts";
import { type RequestGate } from "./request-gate.ts";
import { SessionChecks } from "./session-checks.ts";
import type { EndReason, RunnerEvent } from "./events.ts";
import { textOf } from "./message-text.ts";
import { commitsBetween, headOf, workspaceState } from "./checkpoints/git.ts";
import { headMovedText, lastSeenHead, type HeadMoved } from "./checkpoints/head.ts";
import { reviewInterruptedShell } from "./checkpoints/shell-journal.ts";
import { releaseShells } from "./shell-invocation.ts";
import { reconcileCall } from "./checkpoints/recover.ts";
import type { Verdict } from "./checks/verdict.ts";
import type { VerdictView } from "./checks/view.ts";
import { type RunnerContext, CUT_OFF_REASON, TurnRunningError } from "./runner-contract.ts";

/**
 * Put a gate on this session's model requests until the returned function is
 * called. Every gate must permit each attempt, HTTP retries included; the
 * first refusal stops it, and later gates are not asked. Workers started
 * while it is in force share it.
 */
export function addRequestGate(this: RunnerContext, gate: RequestGate): () => void {
  return this.admission.addGate(gate);
}


/**
 * The folder as the session finds it (milestone eight), right after `session_start` or `session_resumed`:
 * in git, HEAD, the branch and every dirty file, whose contents are stored first. Not a message: it changes
 * nothing sent (ADR-0013).
 */
export function recordWorkspace(this: RunnerContext, earlier?: readonly SessionEvent[]): void {
  const state = workspaceState(this.cwd, this.repo, this.checkpoints);
  this.record.append("workspace", state);
  // A continued session goes on from the HEAD its model was last told of, so a move while it was ended is told at its next turn.
  this.lastHead = (earlier ? lastSeenHead(earlier) : null) ?? state.git?.head ?? null;
}

/**
 * HEAD moved (ticket 04): at a turn's start in a git repository, when HEAD is not the last one the model
 * was told of, `head_moved` is recorded and the notice to send first, `by: "quartermaster"`, returned.
 */
export function headMoved(this: RunnerContext): { moved: HeadMoved; text: string; prompt: { text: string; fields: Record<string, unknown> } } | undefined {
  if (!this.repo) return undefined;
  const now = headOf(this.cwd);
  if (now === null || now === this.lastHead) return undefined;
  const from = this.lastHead;
  this.lastHead = now;
  // A first commit in a repository that had none: nothing the model was told of has moved.
  if (from === null) return undefined;
  const moved: HeadMoved = { from, to: now, commits: commitsBetween(this.cwd, from, now) };
  this.record.append("head_moved", moved);
  const text = headMovedText(moved);
  return { moved, text, prompt: { text, fields: { by: "quartermaster", notice: "head_moved" } } };
}

export function emit(this: RunnerContext, event: RunnerEvent): void {
  const moves = this.phases.hear(event);
  this.admission.activity(event);
  this.options.onEvent(event);
  if (moves) this.tellPhase();
}

/** `phase_changed` to the client, after the event that moved it; never to request gates, as it is no activity. */
export function tellPhase(this: RunnerContext): void {
  const phase = this.phase;
  if (this.phases.changed(phase)) this.options.onEvent({ type: "phase_changed", phase });
}

/** The text of the model's last reply in the session, or undefined before any reply. */
export function lastReply(this: RunnerContext): string | undefined {
  const last = this.messages.findLast((message) => (message as Message).role === "assistant") as Message | undefined;
  return last ? textOf(last.content) : undefined;
}

/**
 * A recovered session's tool calls that never got a result, because qm stopped while they ran or before
 * they started: each gets one now, an error saying so, recorded as any result is, so the next request
 * rebuilds from the record (ADR-0003) and the model knows not to trust that the call's work was done.
 * Only the last reply's calls can be left so, and only in a turn that never ended: a turn that wrote
 * its `turn_usage` ran or refused every call it was going to. A reply that failed or was interrupted
 * is never sent again, the part of a call it holds with it, so a result for that call would reach the
 * provider with no call to answer. Returns how many there were.
 */
export function answerCutOffCalls(this: RunnerContext, earlier: readonly SessionEvent[]): number {
  const sinceUsage = earlier.slice(earlier.findLastIndex((event) => event.type === "turn_usage") + 1);
  if (!sinceUsage.some((event) => event.type === "assistant_message")) return 0;
  const at = this.messages.findLastIndex((message) => (message as Message).role === "assistant");
  const reply = this.messages[at] as Message | undefined;
  if (!reply || reply.role !== "assistant") return 0;
  if (reply.stopReason === "error" || reply.stopReason === "aborted") return 0;
  const after = this.messages.slice(at + 1) as Message[];
  // A message after the reply other than its results: the conversation went on, so nothing is left hanging here.
  if (after.some((message) => message.role !== "toolResult")) return 0;
  const answered = new Set(after.map((message) => (message.role === "toolResult" ? message.toolCallId : "")));
  const calls = reply.content.filter((part) => part.type === "toolCall" && !answered.has(part.id));
  for (const call of calls) {
    if (call.type !== "toolCall") continue;
    // A `write` or `edit` cut off may have changed its file: reconciled as found, before its result (ticket 09).
    const change = reconcileCall(earlier, call.id, { cwd: this.cwd, store: this.checkpoints, seen: this.seen, ...(this.repo ? { repo: this.repo } : {}) });
    if (change) this.record.append("file_changed", { toolCallId: call.id, ...change });
    const review = reviewInterruptedShell(earlier, call.id, this.turns + 1, this.cwd, this.checkpoints, this.shellScan);
    if (review) this.record.append("shell_review", review);
    const message: Message = { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: CUT_OFF_REASON }], isError: true, timestamp: Date.now() };
    this.record.append("tool_result", { message, recovered: true });
    this.messages.push(message);
  }
  return calls.length;
}

/**
 * A recovered session's cut-off turn gets the `turn_usage` it never wrote, marked `recovered`, so the
 * session's totals count its requests. The figures come from the turn's recorded messages, metered as
 * a running turn's are. A request whose reply was never recorded is not in them.
 */
export function meterCutOffTurn(this: RunnerContext, earlier: readonly SessionEvent[], unanswered: number): void {
  const isMessage = (event: SessionEvent) => event.type === "user_message" || event.type === "assistant_message" || event.type === "tool_result";
  const sinceUsage = earlier.slice(earlier.findLastIndex((event) => event.type === "turn_usage") + 1);
  // The results just given to cut-off calls are part of the turn too.
  const count = sinceUsage.filter(isMessage).length + unanswered;
  if (count === 0) return;
  const at = this.messages.length - count;
  this.meter.startTurn(this.messages.slice(0, at));
  for (const message of this.messages.slice(at)) this.meter.observe(message as Message);
  for (const event of sinceUsage) if (event.type === "web_search") this.meter.observeAside(Number(event.sentCharacters) || 0, event.message as Message);
  this.turns++;
  this.record.append("turn_usage", { ...this.meter.endTurn(), logicalTurn: this.turns, recovered: true });
}


/** The verdict on the record as it stands (ticket 02), judged on this session's checks and known failures. */
export function verdict(this: RunnerContext): Verdict {
  return this.sessionChecks.verdict();
}

/** The verdict as the app shows it (`verdictView`), from the ledger: the record is not read. */
export function verdictView(this: RunnerContext): VerdictView {
  return this.sessionChecks.verdictView();
}

/**
 * Run the checks (milestone nine, ADR-0022), between turns: `/verify`, the Verify button, and the baseline.
 * While the baseline is due, the required checks run first as the baseline (`baseline: true`), then the
 * others as usual. Each is decided as a shell call of its command would be (a check the rules would ask
 * about asks), run in the session's shell and folder, and recorded as `check_run` with the file state it
 * ran on. Interrupt stops them. Refused while a turn runs (`TurnRunningError`) and once the session has
 * ended. Returns the verdict after them. `baselineOnly`: the baseline alone, as before the first turn.
 * `afterTurn`: auto-verify, at the end of a turn that changed files (ticket 03). Unless `baselineOnly`, the
 * results are told to the model at the next turn when `checks.tellModel` is on (`SessionChecks.report`).
 */
export function runChecks(this: RunnerContext, options: { baselineOnly?: boolean; afterTurn?: boolean; names?: readonly string[] } = {}): Promise<Verdict> {
  return this.sessionChecks.run(options);
}

/** Write `session_end`. A session ends once: a second call (Ctrl+C after a Handoff ended it) writes nothing. */
export function end(this: RunnerContext, reason: EndReason): void {
  if (this.endReason) return;
  // A dialog still open answers undefined, recorded before the end (ticket 04).
  this.extensions.dialogs.end();
  this.endReason = reason;
  this.suggesting?.stop.abort();
  // Commands still running as jobs end with the session, and so does the language server (ADR-0025).
  this.jobs.stopAll();
  releaseShells(this);
  void this.code?.stop();
  // What a job wrote since the last scan, found once its jobs are stopped: recorded with no tool call.
  for (const change of this.shellScan?.finish() ?? []) this.record.append("file_changed", { ...change });
  // Results stored after the session ended are kept as files only, not indexed.
  this.outputStore?.close();
  // Extensions are told (ticket 03); a handler that fails at once is warned about before `session_end`.
  void this.extensions.events.notify("session_end", { reason });
  this.record.append("session_end", { reason });
  this.admission.budget?.leave(this.record.sessionId);
  unmarkRunning(this.record.sessionId);
  // What the extensions started stops now (ticket 08: MCP servers). Not waited for: each stop begins at once.
  void this.extensions.cleanup();
  // The session's browser, if it was used, closes its context and lets go of the shared Edge. Not waited for, as above.
  void this.sessionBrowser?.close();
}

/**
 * The recall note for a developer message; none when the index fails, which must not stop the turn,
 * and none in a session sent without memory_get (ADR-0016): the note tells the model to call it.
 */
export function recall(this: RunnerContext, text: string) {
  if (!this.tools.some((tool) => tool.name === "memory_get")) return undefined;
  try {
    return this.memory.recall(text);
  } catch {
    return undefined;
  }
}
