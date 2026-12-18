import { isContextOverflow, type AssistantMessage } from "@mariozechner/pi-ai";
import type { RunnerEventListener } from "./events.ts";
import { textOf } from "./message-text.ts";
import { connect, isProvider, type ProviderName } from "./gateway.ts";
import { isPermissionLevel, type PermissionLevel } from "./permissions.ts";
import { firstLines, readEvents, type SessionEvent } from "./record.ts";
import { findRecord } from "./reprint.ts";
import { handoffSuccessor, noteSuccessor, recordPaths } from "./sessions.ts";
import { withHandoffClaim } from "./handoff-claim.ts";
import { Session, type SessionOptions, type HandoffStart } from "./runner.ts";
import { loadExtensions } from "./extensions.ts";
import { newSessionId } from "./record.ts";
import { loadSettings, type ThinkingSetting } from "./settings.ts";
import { modelInEffect, withStartChoice } from "./model-switch.ts";
import { BUILTIN_PROMPTS, fillPlaceholders, normalizeText, type PromptText } from "./prompts.ts";
import { sha256 } from "./requests.ts";
import { asOp } from "./tools/file-op.ts";
import { recoverRun, type Progress } from "./studio.ts";
import { carried, workflowHandoffSection, type CarriedWorkflow } from "./workflows/state.ts";

/**
 * Handoffs (ADR-0002, amended 2026-12-08): the core operations both clients
 * call. `qm run` and `qm serve` drive these three and nothing else:
 *
 * - `requestHandoff`: the session's own model drafts the Handoff in a last
 *   turn; the record gets `handoff` and then `session_end` `"handoff"`.
 * - `readHandoff` / `handoffOf`: a session's Handoff, read from its record.
 * - `startFromHandoff`: a new session whose record starts with `started_from`
 *   and whose first message is the Handoff text alone.
 */

/**
 * Which drafting instruction a Handoff used: its prompt file's `source` (a
 * path, or `builtin`) and the SHA-256 of its text (ADR-0012). Records written
 * before prompt files carry `{ version: 1 }` instead: the instruction was a
 * constant, numbered by hand.
 */
export type InstructionRef = { source: string; hash: string } | { version: number };

/** The reference recorded for a prompt text: its source and the hash of its text. */
export function promptRef(prompt: Pick<PromptText, "source" | "text">): { source: string; hash: string } {
  return { source: prompt.source, hash: sha256(prompt.text) };
}

/**
 * Added to the `user_message` event of a message Quartermaster wrote in the
 * developer's place: the Handoff drafting instruction, with its source and
 * hash. Recorded only; never sent to the provider.
 */
export type WrittenByQuartermaster = {
  writtenBy: "quartermaster";
  purpose: "handoff";
  instruction: { source: string; hash: string };
  /**
   * What extensions added to the instruction (ticket 10: the retrospective's `RETRO.md`), in order,
   * each after a blank line: the extension, and the prompt file its text came from.
   */
  added?: { by: string; prompt?: { name: string; source: string; hash: string } }[];
};

/** The instruction a recorded event (`user_message` or `handoff`) names, old records' version included; undefined when none. */
export function instructionOf(event: SessionEvent): InstructionRef | undefined {
  const instruction = event.instruction as { source?: unknown; hash?: unknown } | undefined;
  if (typeof instruction?.source === "string" && typeof instruction.hash === "string") return { source: instruction.source, hash: instruction.hash };
  if (typeof event.instructionVersion === "number") return { version: event.instructionVersion };
  return undefined;
}

/** Whether a record event is the drafting message of a Handoff, written by Quartermaster. */
export function isHandoffRequest(event: SessionEvent): boolean {
  return event.type === "user_message" && event.writtenBy === "quartermaster" && event.purpose === "handoff";
}

/** How a Handoff's text was made: drafted by the session's model, or built from the record by fixed rules (ticket 05). */
export type Drafted = "model" | "rules";

/** A session's Handoff, and what a new session started from it defaults to (the old session's settings). */
export type Handoff = {
  /** The session the Handoff ended. */
  sessionId: string;
  text: string;
  drafted: Drafted;
  /** The drafting instruction the session had; `{ version: 1 }` in records older than prompt files. */
  instruction: InstructionRef;
  provider: ProviderName;
  model: string;
  cwd: string;
  permissionLevel: PermissionLevel;
  toolOutputCap?: number;
  /**
   * The workflow running when the session ended (milestone thirteen, ticket 05): its stage and any gate
   * pending. A session started from the Handoff goes on with it, whatever the text says.
   */
  workflow?: CarriedWorkflow;
  desktopRun?: Progress;
};

/**
 * What asking for a Handoff came to.
 *
 * With `ok: true` the session has ended with its Handoff. `handoff.drafted`
 * is `"rules"` when the drafting request failed at the context limit and the
 * Handoff was built by fixed rules in its place.
 *
 * Without one, nothing more was recorded and the session is still open;
 * `reason` says why, so a client can offer what fits. After `failed` or `no_text` that is
 * retrying (`requestHandoff` again) or `buildHandoffByRules`; `error` is the
 * provider's reason, after any retries.
 */
export type HandoffRequest =
  | { ok: true; handoff: Handoff }
  | { ok: false; reason: "failed"; error: string }
  | {
      ok: false;
      /** Ctrl+C stopped the drafting turn (`interrupted`), or its reply had no text (`no_text`). */
      reason: "interrupted" | "no_text";
    };

/**
 * Ask a running session for its Handoff. Runs the drafting turn as a normal
 * turn of the session (streamed, costed, warned about, its request recorded),
 * its message marked as written by Quartermaster. When the turn gives a reply,
 * the record gets `handoff` and then `session_end` `"handoff"`, and the
 * Handoff is returned as read back from the record. When the drafting request
 * fails at the context limit, the Handoff is built by fixed rules instead.
 */
export async function requestHandoff(session: Session): Promise<HandoffRequest> {
  if (session.ended) throw new Error(`session ${session.record.sessionId} has ended; a Handoff cannot be drafted`);
  // The instruction the session started with, not the file as it is now (ADR-0012).
  const instruction = session.handoffPrompts.handoff;
  // Extensions ending with the session add to the one drafting turn (ticket 10: the retrospective's
  // proposals are drafted with the Handoff), and the messages they sent go first in it.
  const { before, added } = await session.handoffEnding();
  const marker: WrittenByQuartermaster = {
    writtenBy: "quartermaster",
    purpose: "handoff",
    instruction: promptRef(instruction),
    ...(added.length > 0 ? { added: added.map(({ by, prompt }) => ({ by, ...(prompt ? { prompt } : {}) })) } : {}),
  };
  const text = [instruction.text, ...added.map((each) => each.turn)].join("\n\n");
  const ok = await session.draft([...before, { text, fields: marker }], marker);
  if (session.lastTurnInterrupted) return { ok: false, reason: "interrupted" };
  if (!ok) {
    const failure = draftingFailure(readEvents(session.record.path));
    if (failure.contextLimit) return { ok: true, handoff: buildHandoffByRules(session) };
    return { ok: false, reason: "failed", error: failure.error };
  }
  // The reply is split: each extension that added to the instruction takes its part, in order; the rest is the Handoff.
  let reply = session.lastReply() ?? "";
  for (const { by, reply: take } of added) if (take) reply = session.replyTo(by, take, reply);
  const handoffText = reply.trim();
  if (!handoffText) return { ok: false, reason: "no_text" };
  return { ok: true, handoff: endWithHandoff(session, handoffText, "model") };
}

/**
 * Build a running session's Handoff by fixed rules (`ruleBuiltHandoff`) and
 * end the session with it, as `requestHandoff` does with a drafted one. For a
 * client whose developer chose this after a drafting failure.
 */
export function buildHandoffByRules(session: Session): Handoff {
  if (session.ended) throw new Error(`session ${session.record.sessionId} has ended; a Handoff cannot be built`);
  return endWithHandoff(session, ruleBuiltHandoff(readEvents(session.record.path), session.handoffPrompts.handoffRules.text), "rules");
}

/**
 * The `handoff` event names the session's drafting instruction, as before
 * prompt files, and a rule-built one also the template it was built from.
 */
function endWithHandoff(session: Session, text: string, drafted: Drafted): Handoff {
  const { handoff, handoffRules } = session.handoffPrompts;
  // A running workflow is carried (ticket 05): its state recorded beside the text, and a section added to the text.
  const workflow = carried(session.workflowNow);
  if (workflow && session.workflowStageDue) workflow.instructionsPending = true;
  const carriedText = workflow ? `${text}\n\n${workflowHandoffSection(workflow)}` : text;
  session.record.append("handoff", { text: carriedText, ...(workflow ? { workflow } : {}), drafted, instruction: promptRef(handoff), ...(drafted === "rules" ? { template: promptRef(handoffRules) } : {}) });
  session.end("handoff");
  return handoffOf(readEvents(session.record.path))!;
}

/** The tools whose successful calls count as files written or edited. */
const WRITING_TOOLS = new Set(["write", "edit"]);

/**
 * A Handoff built from a record by fixed rules, in the drafting instruction's
 * sections: Goal is the first message the developer wrote (in a session
 * started from a Handoff, that Handoff's Goal); Done so far the model's last
 * whole reply; Files involved each file a `write` or `edit` call changed,
 * once, in the order first touched. Drafting turns count for none of them. Decisions
 * made, Next steps and Open questions are left empty for the developer to
 * fill. The built-in template labels reports separately from successful calls.
 *
 * The text is `template` (the session's `HANDOFF-RULES.md`; the built-in one
 * by default) with `{{goal}}`, `{{doneSoFar}}` and `{{files}}` filled; a line
 * whose placeholders all come out empty is left out (`fillPlaceholders`).
 */
export function ruleBuiltHandoff(events: readonly SessionEvent[], template = normalizeText(BUILTIN_PROMPTS["HANDOFF-RULES.md"]!)): string {
  let goal: string | undefined;
  let doneSoFar = "";
  const files: string[] = [];
  const paths = new Map<string, string>();
  let drafting = false;
  const startedFrom = events.find((event) => event.type === "started_from");
  for (const event of events) {
    if (event.type === "user_message") {
      drafting = isHandoffRequest(event);
      // Recall, extension prompts and operational notices may precede the developer.
      const workflowRequest = event.notice === "workflow" && typeof event.typed === "string" ? event.typed.trim() : "";
      if (!drafting && goal === undefined && (!event.by || event.by === "developer" || workflowRequest)) {
        const text = workflowRequest || contentText(event.message);
        // A session started from a Handoff: its first message is that Handoff, whose Goal carries on.
        goal = startedFrom && text === String(startedFrom.text).trim() ? (sectionOf(text, "Goal") ?? text) : text;
      }
    } else if (drafting) {
      // Nothing a drafting turn did is part of the work.
      continue;
    } else if (event.type === "assistant_message") {
      // A reply cut off by an error or Ctrl+C is not the model's last word.
      const message = event.message as { stopReason?: unknown } | undefined;
      const text = contentText(event.message);
      if (text && message?.stopReason !== "error" && message?.stopReason !== "aborted") doneSoFar = text;
    } else if (event.type === "tool_call" && WRITING_TOOLS.has(asOp(String(event.name), event.arguments).name)) {
      const path = (event.arguments as { path?: unknown } | undefined)?.path;
      if (typeof path === "string") paths.set(String(event.toolCallId), path);
    } else if (event.type === "tool_result") {
      const message = event.message as { toolCallId?: unknown; isError?: unknown } | undefined;
      const path = paths.get(String(message?.toolCallId));
      if (path !== undefined && !message?.isError && !files.includes(path)) files.push(path);
    }
  }
  const values = { goal: goal ?? "", doneSoFar, files: files.map((file) => `- ${file}`).join("\n") };
  return fillPlaceholders(template, values).trim();
}

/** The text of a recorded message's content, trimmed. */
function contentText(message: unknown): string {
  return textOf((message as { content?: unknown } | undefined)?.content).trim();
}

/** The body of a Handoff's level-two section, trimmed; undefined when it has no such heading. */
function sectionOf(text: string, heading: string): string | undefined {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start < 0) return undefined;
  const end = lines.findIndex((line, i) => i > start && line.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
}

/**
 * Why the last drafting turn in a record failed, from its events: whether
 * the provider refused it at the context limit, and the provider's reason.
 * The limit is seen either in a failed HTTP response (`request_failed`
 * `contextTooLong`, the gateway's reading of each wire's error body) or in an
 * error that came inside the reply stream (Codex's `response.failed`), which
 * Pi's `isContextOverflow` reads from the turn's last reply.
 */
function draftingFailure(events: readonly SessionEvent[]): { contextLimit: boolean; error: string } {
  const start = events.findLastIndex((event) => isHandoffRequest(event));
  const turn = events.slice(start + 1);
  const failed = turn.filter((event) => event.type === "request_failed");
  const reply = turn.findLast((event) => event.type === "assistant_message")?.message as AssistantMessage | undefined;
  const contextLimit = failed.some((event) => event.contextTooLong === true) || (reply !== undefined && isContextOverflow(reply));
  const last = failed.at(-1);
  const error = typeof last?.message === "string" ? last.message : reply?.errorMessage ?? "unknown error";
  return { contextLimit, error };
}

/**
 * A session's Handoff, from its events alone; undefined when it has none.
 * Throws when the record's `session_start` names no known provider or
 * permission level, rather than start a session on settings it did not have.
 */
export function handoffOf(events: readonly SessionEvent[]): Handoff | undefined {
  const start = events.find((event) => event.type === "session_start");
  const handoff = events.findLast((event) => event.type === "handoff");
  if (!start || !handoff) return undefined;
  // A Handoff carries on with the model the session ended on (ADR-0018).
  const run = recoverRun(events);
  const inEffect = modelInEffect(events);
  const provider = String(inEffect.provider);
  const permissionLevel = String(start.permissionLevel);
  const damaged = (what: string) => new Error(`the record of session ${String(start.sessionId)} names an unknown ${what}`);
  if (!isProvider(provider)) throw damaged(`provider "${provider}"`);
  if (!isPermissionLevel(permissionLevel)) throw damaged(`permission level "${permissionLevel}"`);
  return {
    sessionId: String(start.sessionId),
    text: String(handoff.text),
    ...(run && !["stopped","complete"].includes(run.status) ? { desktopRun: run } : {}),
    drafted: handoff.drafted === "rules" ? "rules" : "model",
    instruction: instructionOf(handoff) ?? { version: 1 },
    provider,
    model: String(inEffect.model),
    cwd: String(start.cwd),
    permissionLevel,
    ...(typeof start.toolOutputCap === "number" ? { toolOutputCap: start.toolOutputCap } : {}),
    ...(handoff.workflow && typeof handoff.workflow === "object" ? { workflow: handoff.workflow as CarriedWorkflow } : {}),
  };
}

/**
 * A past session's Handoff, by its id (or a prefix that fits one session).
 * Undefined when the session has none; throws `ReprintError` when there is no
 * such session.
 */
export function readHandoff(sessionId: string): Handoff | undefined {
  return handoffOf(readEvents(findRecord(sessionId)));
}

/**
 * A start from a Handoff that has already started a session: a Handoff starts
 * at most one (ADR-0002, amended). Thrown by `startFromHandoff`; the serve API
 * is to answer it with 409 (ticket 07).
 */
export class HandoffAlreadyStarted extends Error {
  constructor(
    /** The session whose Handoff it is. */
    readonly sessionId: string,
    /** The session already started from it. */
    readonly startedSessionId: string,
  ) {
    super(`the Handoff of session ${sessionId} has already started session ${startedSessionId}`);
  }
}

/**
 * The session started from this session's Handoff, if any: found by scanning
 * every record for a `started_from` naming it, since the old record never
 * names its successor. The runner writes `started_from` as a record's second
 * event, so only each record's first two lines are read.
 *
 * With `known`, from the successors this process knows (`handoffSuccessor`
 * in sessions.ts), reading only records it has not seen: for display and for
 * refusing early. A start's own guard, under its claim, reads every record, so
 * a start never relies on what was known.
 */
export function startedFromHandoffOf(sessionId: string, known = false): string | undefined {
  if (known) return handoffSuccessor(sessionId, readStart);
  for (const path of recordPaths()) {
    const [first, second] = firstLines(path, 2).map(parseEvent);
    if (first && second?.type === "started_from" && second.sessionId === sessionId) return String(first.sessionId);
  }
  return undefined;
}

/** A record's start: the session it was started from by a Handoff, if any, and whether both its first lines are whole. */
function readStart(path: string): { from?: string; id?: string; whole: boolean } {
  const [first, second] = firstLines(path, 2).map(parseEvent);
  const whole = first !== undefined && second !== undefined;
  if (first && second?.type === "started_from" && typeof second.sessionId === "string") return { from: second.sessionId, id: String(first.sessionId), whole };
  return { whole };
}

/** A record line as an event, or undefined when it is not one (an incomplete or damaged line). */
function parseEvent(line: string): SessionEvent | undefined {
  try {
    return JSON.parse(line) as SessionEvent;
  } catch {
    return undefined;
  }
}

/**
 * Throw `HandoffAlreadyStarted` when a session has already started from this session's Handoff:
 * from the successors known, before connecting, and with `direct` by reading every record's start.
 */
function refuseSecondStart(sessionId: string, direct = false): void {
  const started = startedFromHandoffOf(sessionId, !direct);
  if (started !== undefined) throw new HandoffAlreadyStarted(sessionId, started);
}

/** What a client gives to start from a Handoff. Each setting left out defaults to the old session's. */
export type StartFromHandoff = {
  /** Hears the new session's events, as `SessionOptions.onEvent`. */
  onEvent: RunnerEventListener;
  onWorker?: SessionOptions["onWorker"];
  readAnswer?: (signal?: AbortSignal) => Promise<string | undefined>;
  /** Runs a turn an extension starts, as `SessionOptions.startTurn`. */
  startTurn?: SessionOptions["startTurn"];
  /** The text to start from, when the developer edited the Handoff (ticket 04). */
  text?: string;
  provider?: ProviderName;
  model?: string;
  cwd?: string;
  permissionLevel?: PermissionLevel;
  /** A thinking level for the new session, in place of its settings'; one the model offers (`withStartChoice`). */
  thinking?: ThinkingSetting;
  /** A context window in tokens, in place of the model's default; one the model offers. */
  contextWindow?: number;
  toolOutputCap?: number;
  /**
   * Set only by auto-continue (ticket 06): the automatic Handoffs in a row,
   * this one included, from `session.autoContinue`. Recorded in `started_from`.
   */
  autoContinueCount?: HandoffStart["autoContinueCount"];
  beforeFirstTurn?: (session: Session) => void;
};

/**
 * Start a new session from a Handoff. Its record holds `started_from` as the
 * first event after `session_start`; the Handoff text is then sent as its
 * first user message, so its first request is the system prompt, the tool
 * definitions and the Handoff alone. The old record is not touched. Returns
 * the new session at once and its first turn, still running. Throws
 * `HandoffAlreadyStarted` when a session has already started from this
 * Handoff, and `GatewayError` when the provider cannot be reached (no
 * credentials).
 */
export async function startFromHandoff(
  handoff: Handoff,
  options: StartFromHandoff,
): Promise<{ session: Session; firstTurn: Promise<boolean> }> {
  // Refused before connecting, so a refusal costs nothing...
  refuseSecondStart(handoff.sessionId);
  const text = options.text ?? handoff.text;
  const reached = await connect(options.provider ?? handoff.provider, options.model ?? handoff.model);
  // Refused (`ChoiceRefused`) before the claim, so a level or window the model lacks starts nothing.
  const connection = withStartChoice(reached, { thinking: options.thinking, contextWindow: options.contextWindow });
  const toolOutputCap = options.toolOutputCap ?? handoff.toolOutputCap;
  // Loaded before the claim: `new Session` must write `started_from` synchronously under it.
  const cwd = options.cwd ?? handoff.cwd;
  const settings = loadSettings(cwd);
  const extensions = await loadExtensions({ cwd, settings, model: connection.model.id, sessionId: newSessionId() });
  // ...and checked again after it, under the claim (handoff-claim.ts): `new Session`
  // writes `started_from` synchronously, so no other start, in this process or
  // another, can come between this scan and that write.
  const session = await withHandoffClaim(handoff.sessionId, () => {
    refuseSecondStart(handoff.sessionId, true);
    return new Session({
      connection,
      cwd,
      settings,
      extensions,
      permissionLevel: options.permissionLevel ?? handoff.permissionLevel,
      onEvent: options.onEvent,
      ...(options.onWorker ? { onWorker: options.onWorker } : {}),
      ...(options.readAnswer ? { readAnswer: options.readAnswer } : {}),
      ...(options.startTurn ? { startTurn: options.startTurn } : {}),
      ...(toolOutputCap !== undefined ? { toolOutputCap } : {}),
      ...(options.thinking ? { thinking: options.thinking } : {}),
      startedFrom: {
        sessionId: handoff.sessionId,
        text,
        ...(options.autoContinueCount !== undefined ? { autoContinueCount: options.autoContinueCount } : {}),
        ...(handoff.workflow ? { workflow: handoff.workflow } : {}),
        // Only the same desktop project inherits a run. Its reports belong to the previous session.
        ...(options.onWorker && cwd === handoff.cwd && handoff.desktopRun ? { desktopRun: { ...handoff.desktopRun, call: undefined } } : {}),
      },
    });
  });
  noteSuccessor(handoff.sessionId, session.record.sessionId, session.record.path);
  options.beforeFirstTurn?.(session);
  return { session, firstTurn: session.turn(text) };
}
