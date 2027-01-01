import { recordRun } from "./run-record.ts";
import { FileOutputStore } from "./context/output-store.ts";
import { modelInEffect } from "./model-switch.ts";
import { type SessionEvent } from "./record.ts";
import { rebuildRequest, RequestLog, type SentRequest } from "./requests.ts";
import { decide } from "./permissions.ts";
import { TurnRecorder } from "./turn-recorder.ts";
import { RequestAdmission } from "./request-gate.ts";
import { SessionChecks } from "./session-checks.ts";
import { SessionWorkflow } from "./session-workflow.ts";
import { AttemptLog } from "./retry.ts";
import type { SessionOptions } from "./session-options.ts";
import { STAGE_DONE } from "./workflows/tool.ts";
import { type RunnerContext, TurnRunningError } from "./runner-contract.ts";

export function attachServices(this: RunnerContext, options: SessionOptions) {
  const { continuing: earlier, connection } = options;
  const { chatOnly: chat, shell } = this;
  const { settings } = this.settings;
  this.admission = new RequestAdmission({
    record: this.record,
    emit: (event) => this.emit(event),
    meter: this.meter,
    connection: () => this.connection,
    turnSignal: () => this.current?.signal,
    ...(options.workerCancelled ? { workerCancelled: options.workerCancelled } : {}),
    ...(options.readAnswer ? { readAnswer: options.readAnswer } : {}),
  });
  this.recorder = new TurnRecorder({
    record: this.record,
    emit: (event) => this.emit(event),
    cwd: this.cwd,
    toolOutputCap: this.toolOutputCap,
    turn: () => this.turns,
    skills: () => this.discoveredSkills,
    compact: this.compact,
    seen: this.seen,
    shellScan: this.shellScan,
    code: this.code,
    setPhase: (phase) => { this.interruptPhase = phase; },
    startStep: () => this.attempts.startStep(),
    observe: (message) => {
      const charge = this.meter.observe(message);
      if (charge) this.admission.charge(charge);
      // The Working Line's figures, after each response (milestone six): sent, never recorded.
      if (message.role === "assistant") {
        const progress = this.meter.progress();
        if (progress) this.emit({ type: "usage_progress", ...progress });
      }
    },
    developerMessage: () => {
      this.autoContinueCount = 0;
      this.jobs.developerMessage();
      this.leadJobs = 0;
    },
    takeReply: () => {
      const reply = this.replyController;
      this.replyController = undefined;
      return reply;
    },
    userStopped: () => this.userStopped,
    replyRecorded: (message) => this.admission.replyRecorded(message),
  });
  // The tool set and commands are fixed from here on (ADR-0006).
  options.extensions.close();
  // The checks (session-checks.ts): a new session's baseline is due before its first turn (ticket 02), a continued
  // one's results it was never told are told at its first turn (ticket 03).
  this.sessionChecks = new SessionChecks({
    record: this.record,
    ledger: this.ledger,
    emit: (event) => this.emit(event),
    settings: this.settings,
    cwd: this.cwd,
    repo: this.repo,
    shell: this.shell,
    permissionLevel: this.permissionLevel,
    rules: this.rules,
    browserOrigins: this.browserOrigins,
    readOnlyTools: this.readOnlyTools,
    ...(options.readAnswer ? { readAnswer: options.readAnswer } : {}),
    decide: (check, toolName, args) => this.decideGated(check, toolName, args),
    outputStore: (dir) => (this.outputStore ??= new FileOutputStore(dir)),
    concurrentJob: () => this.backgroundJobs.some(job => job.endedAt === undefined),
    ended: () => this.ended,
    turnRunning: () => this.current !== undefined,
    thinking: () => ({ reasoning: !!this.model.reasoning, level: this.thinking, levels: this.connection.thinkingLevels }),
    ran: (found) => { this.flow.refreshGate(found); },
    // A worktree made for this session (a writing worker's, `workIn`'s): its setup runs before the baseline.
    worktree: options.worktree !== undefined,
  }, earlier, this.access, (message) => new TurnRunningError(message));
  // Dialogs (ticket 04) can be shown from here on: each is recorded, and sent to the client.
  options.extensions.dialogs.attach({ record: (fields) => this.record.append("dialog", fields), emit: (event) => this.emit(event) });
  // Extensions' warnings (ticket 08) are recorded and shown, those given while loading first.
  options.extensions.warnings.attach((warning) => {
    this.record.append("warning", warning);
    this.emit({ type: "warning", warning });
  });
  // Event handlers and messages (ticket 03) from here on too: a failing handler is a recorded warning.
  options.extensions.events.attach({
    warn: (by, event, problem) => this.extensionWarning(by, event, problem),
    send: (by, text, sendOptions) => this.sendMessage(by, text, sendOptions),
    propose: (by, drafts) => this.propose(by, drafts),
  });
  const from = options.startedFrom;
  if (from && !earlier) {
    // A worker's: its chief, call, job, access, first message and the prompt file that framed it (ADR-0023).
    if (from.kind === "brief") this.record.append("started_from", { ...from });
    else {
      const { sessionId, text, autoContinueCount, workflow } = from;
      // The workflow the Handoff carries (ticket 05): this session goes on with its stage, a pending gate still pending.
      this.record.append("started_from", { sessionId, text, ...(options.liveLead ? { liveLead: true } : {}), ...(autoContinueCount !== undefined ? { autoContinueCount } : {}), ...(workflow ? { workflow } : {}) });
    }
  }
  if (!earlier && this.previousRun) recordRun(this.record, this.previousRun);
  // The workflow its record says (milestone thirteen): a continued session's, or the one `started_from` carries.
  this.flow = new SessionWorkflow({
    record: this.record,
    emit: (event) => this.emit(event),
    cwd: this.cwd,
    chatOnly: this.chatOnly,
    ended: () => this.ended,
    busy: () => this.current !== undefined || this.sessionChecks.running,
    hasStageDone: () => this.tools.some((tool) => tool.name === STAGE_DONE),
    disabledSkills: () => this.disabledSkills,
    checkNames: () => this.checks.map((check) => check.name),
    verdict: () => this.verdict(),
    events: () => this.ledger.events,
    runChecks: (options) => this.runChecks(options),
    sendTurn: (prompt) => this.run([...this.takeWaiting(), prompt]),
  }, earlier, from, (message) => new TurnRunningError(message));
  // A new session's folder as it finds it: after `started_from`, which must stay the record's second event (handoff.ts).
  if (!earlier && !chat) this.recordWorkspace();
  // The last request before the break, so the first one after it is judged against it for the cache warning;
  // unless the model changed after it, when the cache starts over anyway (ADR-0018).
  const last = earlier ? lastRequest(earlier) : undefined;
  if (last) this.warnings.observeRequest(last);
  if (earlier && (modelInEffect(earlier).changedAt ?? -1) > (earlier.findLast((event) => event.type === "request" && event.purpose === undefined)?.seq ?? -1)) this.warnings.modelChanged();
  // Every request is written to the record, with its hash, before it is sent.
  const requests = new RequestLog(this.record, earlier, { delta: this.settings.settings.record.requestDeltas });
  // Failed attempts and retries are recorded too, each retry as a request of its own.
  this.attempts = new AttemptLog(this.record, () => requests.lastIndex, (text) => this.emit({ type: "retry", text }));
  this.watchConnection = (watched) =>
    watched.watch(
      (request) => {
        // Parsed once: the request log hands the prefix watch the body it parsed.
        const body = requests.write(request, watched.provider === "copilot" ? watched.model.input.includes("image") : undefined, this.aside);
        // A tool's own request is no turn of the conversation: its prefix says nothing of the cache's.
        if (this.aside === undefined) this.warnings.observeBody(body);
      },
      this.attempts,
      (scan) => this.meter.noteResponse(scan),
      () => this.admission.beforeAttempt(),
    );
  this.responses = this.watchConnection(connection);
  this.admission.join(earlier, this.options.budget, this.settings.settings.budgets, !!options.liveLead);
  // Told once everything is in place; a handler may send a message, or start a turn, from here.
  void options.extensions.events.notify("session_start", { continued: earlier !== undefined });
}

/** The last request a record holds, rebuilt and verified from it; undefined when there is none or it does not verify. */
function lastRequest(events: readonly SessionEvent[]): SentRequest | undefined {
  const request = events.findLast((event) => event.type === "request" && event.purpose === undefined);
  if (!request || typeof request.index !== "number") return undefined;
  const rebuilt = rebuildRequest(events as SessionEvent[], request.index);
  if (!rebuilt.ok) return undefined;
  return { method: String(request.method), url: String(request.url), headers: (request.headers ?? {}) as Record<string, string>, bytes: rebuilt.bytes };
}
