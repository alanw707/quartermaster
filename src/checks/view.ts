import type { SessionEvent } from "../record.ts";
import { changeTurns } from "../checkpoints/restore.ts";
import { checkRunWords, type CheckRunEvent } from "./events.ts";
import { resultWords, took } from "./words.ts";
import { outcomeWords, recordedChecks, verdict, type CheckOutcome, type CheckVerdict, type Verdict, type VerdictOptions } from "./verdict.ts";

/**
 * The verdict as the app and `qm verify` show it (milestone nine, ticket 05):
 * each check's outcome with its latest run and its baseline beside it, and,
 * for the "Not verified" mark, the verdict at the end of each turn that
 * changed files. Pure: a function of the record's events.
 */

/** One run of a check, as shown: what the record holds, less the permission, with its words. */
export type CheckRunView = {
  visual?: import("../browser/visual-config.ts").VisualEvidence;
  /** `check typecheck: failed, exit 2 (3.1s)`, as `qm run` prints it. */
  words: string;
  exitCode?: number;
  timedOut?: true;
  skipped?: "denied" | "interrupted";
  missing?: true;
  durationMs: number;
  /** Its whole output, in the session's Output Store (`GET /api/sessions/:id/check-output/:ref`). */
  outputRef?: string;
  tail?: string;
  baseline?: true;
  time: string;
};

export type CheckView = {
  name: string;
  command: string;
  required: boolean;
  outcome: CheckOutcome;
  /** The outcome alone, as after the check's name: "failed (new)". */
  outcomeWords: string;
  latest?: CheckRunView;
  baseline?: CheckRunView;
  /**
   * The turn whose file changes a non-passing result is about (#110), as the Changes tab and the Inspector number
   * turns: for a stale result, the first turn to change files after it ran; for a new failure or a timeout, the last
   * before it ran, unless a restore since undid it. Absent for a current pass, a check never run, a failure already
   * there at start or known, a command not found, or a result no recorded turn's changes bear on.
   */
  changesTurn?: number;
};

/** The verdict at the end of one turn that changed files: the turn's calls that changed them, to find its reply by. */
export type TurnVerdict = { toolCallIds: string[]; verified: boolean; whyNot: string[] };

export type VerdictView = {
  evidence?: import("../browser/tool.ts").BrowserActionFields[];
  verified: boolean;
  whyNot: string[];
  checks: CheckView[];
  /** The session changed files (a `file_changed` event). */
  changed: boolean;
  /** Each turn that changed files, in order, with the verdict as it stood when the next such turn's changes began (the last: now). */
  turns: TurnVerdict[];
};

function runView(run: CheckRunEvent): CheckRunView {
  return {
    ...(run.visual ? {visual: run.visual} : {}),
    words: checkRunWords(run),
    ...(typeof run.exitCode === "number" ? { exitCode: run.exitCode } : {}),
    ...(run.timedOut ? { timedOut: true as const } : {}),
    ...(run.skipped ? { skipped: run.skipped } : {}),
    ...(run.missing ? { missing: true as const } : {}),
    durationMs: run.durationMs,
    ...(run.outputRef ? { outputRef: run.outputRef } : {}),
    ...(run.tail ? { tail: run.tail } : {}),
    ...(run.baseline ? { baseline: true as const } : {}),
    time: run.time,
  };
}

/**
 * The record's `file_changed` events in turns, as `qm changes` counts them: a change belongs to
 * the turn after the last `turn_usage` before it (`changeTurns`: one found at the session's end, its last call's). Each with the index of its first change.
 */
function changedTurns(events: readonly SessionEvent[]): { turn: number; first: number; last: number; toolCallIds: string[] }[] {
  const turns: { turn: number; first: number; last: number; toolCallIds: string[] }[] = [];
  const turnOf = changeTurns();
  events.forEach((event, index) => {
    const at = turnOf(event);
    if (!at) return;
    const { turn, toolCallId: id } = at;
    let current = turns.at(-1);
    if (current?.turn !== turn) turns.push((current = { turn, first: index, last: index, toolCallIds: [] }));
    current.last = index;
    if (!current.toolCallIds.includes(id)) current.toolCallIds.push(id);
  });
  return turns;
}

/**
 * The view of the verdict on `events`. `now`: the verdict as the running session judges it (its own
 * checks and HEAD); by default the record's (`verdict(events, options)`). A turn's verdict is the one
 * on the record up to the next changing turn's first change, so checks run after it count for it.
 */
export function verdictView(events: readonly SessionEvent[], options: VerdictOptions = {}, now: Verdict = verdict(events, options)): VerdictView {
  const turns = changedTurns(events);
  // With no configured checks, all historical prefixes have the same outcome.
  // Avoid copying and rescanning the whole record once per changing turn.
  const noChecks = options.checks !== undefined ? options.checks.length === 0 :
    !events.some(e => (e.type === "session_start" || e.type === "session_resumed") && recordedChecks([e]).list.length > 0);
  const unchecked = noChecks && turns.length > 1 ? verdict([], { checks: [] }) : undefined;
  return {
    verified: now.verified,
    whyNot: now.whyNot,
    checks: now.checks.map((check) => ({
      name: check.name,
      command: check.command,
      required: check.required,
      outcome: check.outcome,
      outcomeWords: check.reused ? "previous pass reused" : outcomeWords(check.outcome),
      ...(check.latest ? { latest: runView(check.latest) } : {}),
      ...(check.baseline ? { baseline: runView(check.baseline) } : {}),
      ...changesTurnOf(events, turns, check),
    })),
    ...browserEvidence(events),
    changed: turns.length > 0,
    turns: turns.map((turn, n) => {
      const next = turns[n + 1];
      // An earlier turn is judged on the HEAD the record knew then; the last, as now.
      const { head: _head, fileState: _now, ...rest } = options;
      const then = next ? unchecked ?? verdict(events.slice(0, next.first), rest) : now;
      return { toolCallIds: turn.toolCallIds, verified: then.verified, whyNot: then.whyNot };
    }),
  };
}

/** `CheckView.changesTurn`: where in the record a non-passing result's evidence is. */
function changesTurnOf(events: readonly SessionEvent[], turns: ReturnType<typeof changedTurns>, check: CheckVerdict): { changesTurn?: number } {
  // A failure already there at start, known, or a command not found is not this session's doing: no turn is blamed.
  if (!check.latest || check.reused || !BLAMABLE.has(check.outcome)) return {};
  // The same event object when judged on these events; else found by its number in the record.
  const latest = check.latest;
  const at = events.includes(latest) ? events.indexOf(latest) : events.findIndex((event) => event.type === "check_run" && event.seq === latest.seq);
  if (at < 0) return {};
  if (check.outcome === "stale") {
    const found = turns.find((turn) => turn.last > at);
    return found ? { changesTurn: found.turn } : {};
  }
  const found = turns.findLast((turn) => turn.first < at);
  // A restore between the turn's changes and the run undid some or all of them: its diff is no longer what ran.
  if (!found || events.slice(found.last + 1, at).some((event) => event.type === "restored")) return {};
  return { changesTurn: found.turn };
}

/** The outcomes a turn's changes can have caused, so the Checks tab names that turn. */
const BLAMABLE = new Set<CheckOutcome>(["fail-new", "timeout", "stale"]);

/** The verdict in one sentence, as `qm verify` and `qm run` end with it: "Verified." or "Not verified: tests failed (new)." */
export function verdictSentence(found: Pick<Verdict, "verified" | "whyNot">): string {
  return found.verified ? "Verified." : `Not verified: ${found.whyNot.join("; ")}.`;
}

/** Each check on a line of its own, as `qm verify` prints them: `  tests: failed (new) · 1.2s · baseline passed`. */
export function verdictLines(view: Pick<VerdictView, "checks">): string[] {
  return view.checks.map((check) => {
    const parts = [`${check.name}: ${check.outcomeWords}${check.required ? "" : " (optional)"}`];
    if (check.latest && !check.latest.skipped) parts.push(took(check.latest.durationMs));
    parts.push(check.baseline ? `baseline ${resultWords(check.baseline)}` : "no baseline");
    return `  ${parts.join(" · ")}`;
  });
}

function browserEvidence(events: readonly SessionEvent[]) {
  const evidence = events.filter(e => e.type === "browser_action" && (e.screenshot || e.console || e.refused)) as unknown as import("../browser/tool.ts").BrowserActionFields[];
  return evidence.length ? { evidence } : {};
}
