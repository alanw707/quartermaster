import { resolve } from "node:path";
import { inside, realOrNearest } from "./tools/context.ts";
import { gitInfo } from "./workspace.ts";
import { fixedCharacters } from "./context/size.ts";
import { type AgentMessage } from "@mariozechner/pi-agent-core";
import { toolDefinitions, readOnlyCall } from "./tools/index.ts";
import { FileOutputStore, outputsDir, type OutputStore } from "./context/output-store.ts";
import { summaryRange } from "./context/summary.ts";
import { readRecord } from "./record.ts";
import { decide, decideWithoutAsking, deniedReason, type ReadOnlyCheck } from "./permissions.ts";
import { proposePrefix } from "./permission-rules.ts";
import { asOp } from "./tools/file-op.ts";
import type { AccessBlock, ExtensionBlock } from "./events.ts";
import { cappedLimit } from "./handoff-settings.ts";
import { USE_TOOL } from "./lookup.ts";
import { promptGate } from "./workers/delegate.ts";
import { RENAME } from "./code/tools.ts";
import { READ_JOB_REFUSAL } from "./workers/jobs.ts";
import { type BrowserActionFields, type BrowserHost } from "./browser/tool.ts";
import { askProvider, canSearch, searchPrompt, sourcesOf, WEB_SEARCH, type SearchReply } from "./web/search.ts";
import { type RunnerContext, INTERRUPTED_REASON } from "./runner-contract.ts";
import { WINDOWS_DESKTOP } from "./tools/windows-desktop.ts";

/** The session's Output Store, opened on first use. Its index, when rebuilt, reads the record so far. */
export function outputs(this: RunnerContext): OutputStore {
  this.outputStore ??= new FileOutputStore(outputsDir(this.record.sessionId), { events: () => readRecord(this.record.path, () => {}) });
  return this.outputStore;
}

/**
 * The messages a request is sent with (ADR-0020): the conversation, with each masked tool result as its
 * one-line reference. When the request would pass the masking threshold, the next batch is chosen and
 * recorded here, before the request goes. With history summaries on (ADR-0028, an experiment), the older
 * messages then go as one summary, decided and recorded the same way. Nothing else may change what is sent (ADR-0013).
 */
export function maskOld(this: RunnerContext, messages: AgentMessage[]): AgentMessage[] {
  // Measured against the capped limit (`contextCap`), as the handoff and the warning are.
  const limit = this.meter.contextLimit ? cappedLimit(this.meter.contextLimit, this.settings.settings.contextCap) : null;
  if (this.context.sized && limit) this.fixedChars ??= fixedCharacters(this.systemPrompt, toolDefinitions(this.tools));
  const sizing = { fixedChars: this.fixedChars ?? 0, limit, provider: this.connection.provider, model: this.model.id };
  for (const decision of this.context.plan(messages, sizing)) {
    if (decision.rule === "mask") {
      const { lines, ...batch } = decision.batch;
      this.record.append("context_masked", { rule: "mask", ...batch });
    } else if (decision.rule === "summarise") {
      const { batch } = decision;
      const range = summaryRange(readRecord(this.record.path, () => {}), batch.messages);
      this.record.append("history_summarised", { range, text: batch.text, rule: "summarise", reason: batch.reason, tokens: batch.tokens, savedTokens: batch.savedTokens });
    } else {
      this.record.append("context_masked", { toolCallIds: [...decision.lines.keys()], rule: "repeat", reason: "Identical results already in the visible history" });
    }
  }
  const sent = this.context.sent(messages);
  if (this.context.masks.size || this.context.summary) this.meter.sentHistory(sent);
  return sent;
}
/** A `browser_action` (ticket 02): recorded, and told to the client. */
export function recordBrowserAction(this: RunnerContext, fields: BrowserActionFields): void {
  if (this.endReason) return;
  this.record.append("browser_action", { ...fields });
  this.emit({ type: "browser_action", ...fields });
}

/** What the `browser` tool uses of this session. */
export function browserHost(this: RunnerContext): BrowserHost {
  return {
    browser: () => this.browser,
    origins: this.browserOrigins,
    outputCap: this.toolOutputCap,
    screenshotsDir: () => outputsDir(this.record.sessionId),
    record: (fields) => this.recordBrowserAction(fields),
    evidenceTarget: (target) => {
      const { checks, acceptance } = this.settings.settings;
      const name = target.trim();
      if (checks.list.some(check => check.name === name)) return {kind: "check", name};
      const n = Number(name);
      const text = acceptance[n - 1];
      if (/^[1-9]\d*$/.test(name) && text) return {kind: "criterion", number: n, text};
      return "Choose a configured check name or acceptance criterion number.";
    },
  };
}

/** The loop's `beforeToolCall`: decide (asking if the level and rules say so), record the decision, block a denied call. */
export async function checkPermission(this: RunnerContext, toolCallId: string, name: string, args: unknown, signal?: AbortSignal) {
  // A call reached after Ctrl+C does not run, and nobody is asked about it.
  if (signal?.aborted || this.options.workerCancelled?.()) return { block: true, reason: INTERRUPTED_REASON };
  // A `use_tool` call is decided as the call it makes, by the inner tool's own name (ADR-0014). One whose
  // tool is not behind the lookup, or whose arguments do not match its schema, throws here: the loop
  // answers it as a tool error, and it is never asked about, as a top-level call with bad arguments is not.
  const inner = name === USE_TOOL && this.lookup ? this.lookup.inner(args) : undefined;
  const asked = inner ? inner.name : name;
  const askedArgs = inner ? inner.arguments : args;
  const via = inner ? { inner: inner.name } : {};
  const localDesktop = name === WINDOWS_DESKTOP && this.bot?.name === "quartermaster" && this.options.coordinate && this.options.readDesktopAnswer;
  const setupShell = this.bot?.name === "quartermaster" && !!this.options.coordinate && this.settings.setupShell && asked === "shell";
  if (this.bot && !setupShell && !localDesktop && asked !== "delegate" && asked !== "tasks" && !this.readOnlyCall(asked, askedArgs)) {
    const reason = "Bots must delegate changes to an approved specialist.";
    this.record.append("permission", { toolCallId, name, ...via, decision: "denied", by: "access", how: "access", reason });
    return { block: true, reason };
  }
  // An extension's `tool_call` handler may block the call (ticket 03), before anyone is asked about it.
  // It sees the tool that would run: for `use_tool`, the inner tool, by its name and arguments.
  if (this.extensions.events.handles("tool_call")) {
    const blocked = await this.extensions.events.toolCall({ toolCallId, name: asked, arguments: askedArgs, ...(inner ? { via: "use_tool" as const } : {}) });
    if (blocked) {
      const decision: ExtensionBlock = { decision: "denied", by: blocked.by, how: "extension", reason: blocked.reason };
      // Recorded before the denial is sent to the model, as any decision is.
      this.record.append("permission", { toolCallId, name, ...via, ...decision });
      this.emit({ type: "permission_decided", toolCallId, name, ...via, ...decision });
      return { block: true, reason: `The extension "${blocked.by}" blocked this call: ${blocked.reason}` };
    }
  }
  // The native tool itself asks for a fresh, operation-specific approval even at yolo.
  if (name === WINDOWS_DESKTOP) return undefined;
  const before = this.recorder.previousFor(toolCallId);
  const previous = before === undefined ? {} : { previous: before };
  // For a shell call, the prefix "always" would save, so the app can offer it to confirm or edit.
  const command = (askedArgs as { command?: unknown } | undefined)?.command;
  this.outsideOnce = undefined;
  const op = asOp(asked, askedArgs);
  const path = (op.args as { path?: unknown } | undefined)?.path;
  const target = this.bot?.name === "quartermaster" && this.options.coordinate && !this.options.agent && !this.access && (op.name === "read" || op.name === "ls") &&
    typeof path === "string" && !/^(skill:|[\\/]{2})|[\x00-\x1f]/i.test(path) ? resolve(this.cwd, path) : undefined;
  const outside = target && !inside(this.cwd, target) && !this.skillReadRoots.some(root => inside(root, target)) ? target : undefined;
  const proposal = outside ? { proposal: "" } : asked === "shell" && typeof command === "string" ? { proposal: setupShell ? "" : proposePrefix(command) } : {};
  const ask = (description: string) =>
    this.emit({ type: "permission_asked", toolCallId, name, ...via, arguments: askedArgs, description, ...previous, ...proposal });
  this.interruptPhase = { during: "permission", toolCallId };
  const askPrefix = (proposal: string, problem?: string) =>
    this.emit({ type: "permission_prefix_asked", toolCallId, name, ...via, proposal, ...(problem ? { problem } : {}) });
  // Only shell and web search can ask on a read job, never inheriting yolo.
  const readJob = this.access === "read";
  // A rename (milestone eleven, ticket 04) is worked out before it is decided: the prompt shows its diff per file, and
  // the call applies exactly those edits. One that cannot be worked out changes nothing, so it is decided as read-only.
  let description: string | undefined;
  let writes: string[] | undefined;
  let readOnly: ReadOnlyCheck = this.readOnlyCall;
  if (asked === RENAME && this.code && !readJob) {
    const plan = await this.code.planRename(toolCallId, askedArgs);
    if ("error" in plan) readOnly = (tool, args) => tool === RENAME || this.readOnlyCall(tool, args);
    else {
      description = plan.description;
      writes = plan.files.map((file) => file.full);
    }
  }
  const setupBlocked = () => gitInfo(this.cwd, true).then(info => !!info?.head, () => true);
  if (setupShell && await setupBlocked()) {
    this.interruptPhase = { during: "tool", toolCallId };
    return { block: true, reason: "Setup commands are only available before the first Git commit. Delegate this work to a specialist." };
  }
  const decision = setupShell || outside ? await this.decideGated({
    level: "ask", question: toolCallId, signal,
    ask: details => ask(outside ? `Allow once outside this project?\n${op.name === "ls" ? "List folder" : "Read file"}: ${outside}\nThe result will be sent to your model.` : `Run once in ${this.cwd}. This command acts directly on your files, outside worker review.\n${details}`),
    readAnswer: async (abort, id) => (await this.options.readAnswer?.(abort, id)) === "y" ? "yes" : "no",
  }, asked, askedArgs) :
    readJob && (asOp(asked, askedArgs).name === "write" || asOp(asked, askedArgs).name === "edit" || asked === RENAME)
      ? undefined
      : readJob && asked !== "shell" && asked !== WEB_SEARCH
        ? await decide({ level: "ask", ask: () => {}, rules: this.rules, signal, readOnly: this.readOnlyCall }, asked, askedArgs)
        : await this.decideGated(
            { level: readJob && !(asked === WEB_SEARCH && this.agentSearch) ? "ask" : this.permissionLevel, ask, askPrefix, readAnswer: this.options.readAnswer, question: toolCallId, rules: this.rules, signal, readOnly, cwd: this.cwd, ...(description ? { description } : {}), ...(writes ? { writes } : {}) },
            asked,
            askedArgs,
          );
  if (readJob && (!decision || decision.by === "end_of_input")) {
    this.interruptPhase = { during: "tool", toolCallId };
    const refused: AccessBlock = { decision: "denied", by: "access", how: "access", reason: READ_JOB_REFUSAL };
    this.record.append("permission", { toolCallId, name, ...via, ...refused });
    this.emit({ type: "permission_decided", toolCallId, name, ...via, ...refused });
    return { block: true, reason: READ_JOB_REFUSAL };
  }
  if (!decision) throw new Error("unreachable: a call was neither decided nor refused");
  this.interruptPhase = { during: "tool", toolCallId };
  // Recorded before the tool runs, or before the denial is sent to the model.
  this.record.append("permission", { toolCallId, name, ...via, ...decision });
  this.emit({ type: "permission_decided", toolCallId, name, ...via, ...decision });
  if (decision.by === "interrupt" || signal?.aborted || this.options.workerCancelled?.()) return { block: true, reason: INTERRUPTED_REASON };
  if (setupShell && decision.decision === "allowed" && await setupBlocked())
    return { block: true, reason: "Workspace changed during approval. No command ran. Delegate to a worker." };
  if (outside && decision.decision === "allowed" && realOrNearest(outside) === outside)
    this.outsideOnce = { id: toolCallId, tool: op.name, path: outside };
  return decision.decision === "denied" ? { block: true, reason: deniedReason(asked) } : undefined;
}

/**
 * One web search (ADR-0031), inside the turn that called it: admitted by the budgets as every request is,
 * recorded by the session's request path with its `purpose`, and metered, its reply kept as a `web_search`
 * event. Tools run one at a time, so no other request of the session is made meanwhile.
 */
export async function searchWeb(this: RunnerContext, toolCallId: string, query: string, signal: AbortSignal | undefined): Promise<SearchReply> {
  const connection = this.connection;
  if (!canSearch(connection)) throw new Error(`Web search is not available with ${connection.provider}. It needs a session on codex or anthropic.`);
  this.assertWorkerModel(connection);
  const turn = signal ?? this.current?.signal ?? new AbortController().signal;
  if (!(await this.admission.admitRequest(turn))) throw new Error("The web search was not sent: a budget is reached.");
  this.aside = WEB_SEARCH;
  try {
    const reply = await askProvider(connection, query, signal);
    const sentCharacters = searchPrompt().length + query.length;
    const charge = this.meter.observeAside(sentCharacters, reply.message);
    this.record.append("web_search", { toolCallId, query, searches: reply.trace.searches, sources: sourcesOf(reply.trace), sentCharacters, message: reply.message });
    this.admission.replyRecorded(reply.message);
    if (charge) this.admission.charge(charge);
    const progress = this.meter.progress();
    if (progress) this.emit({ type: "usage_progress", ...progress });
    return reply;
  } finally {
    this.aside = undefined;
  }
}


/**
 * `decide`, with a worker's prompt gate (ticket 03) around a decision that asks: one the level, a rule or a
 * read-only tool settles is made at once, so a worker never waits on another's prompt for a call nobody asks about.
 */
export async function decideGated(this: RunnerContext, check: Parameters<typeof decide>[0], toolName: string, args: unknown) {
  const gate = this.options.promptGate ?? (this.options.onWorker ? this.sharedGate : undefined);
  if (!gate) return decide(check, toolName, args);
  return decideWithoutAsking(check, toolName, args) ?? (await gate(() => decide(check, toolName, args)));
}
