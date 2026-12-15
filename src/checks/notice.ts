import type { ThinkingSetting } from "../settings.ts";
import type { SessionEvent } from "../record.ts";
import type { CheckOutcome, FailingTests, Verdict } from "./verdict.ts";

/**
 * Telling the model the checks' results (milestone nine, ticket 03; ADR-0013,
 * ADR-0022). When `checks.tellModel` is on, the verdict after the checks that
 * ran (after a turn that changed files, or `/verify`) is sent at the start of
 * the next turn, before the developer's message, as a user message recorded
 * `by: "quartermaster"`, `notice: "checks"`, right after the `checks_reported`
 * event that holds the verdict it says. Pure: the text is a function of that
 * event's verdict, so the Exchange and `qm run` say it from the record.
 */

/** How many lines of a failing check's output the notice carries. */
export const NOTICE_TAIL_LINES = 5;
/** How many failing tests the notice names per check and class; the rest are counted. */
export const NOTICE_TESTS = 10;

export type { FailingTests };

/** One check as `checks_reported` records it: its outcome, and for one that did not pass, the end of its output. */
export type ReportedCheck = {
  reused?: true;
  name: string;
  required: boolean;
  outcome: CheckOutcome;
  /** "typecheck failed (new)". */
  words: string;
  /** The last few lines of its output, for a check that ran and did not pass. */
  tail?: string;
  /** Its failing tests by class (ticket 04), when its format names them and some fail. */
  tests?: FailingTests;
};

/** The verdict as `checks_reported` records it: what the model is told. */
export type ReportedVerdict = { boost?: { from: ThinkingSetting; to: ThinkingSetting }; verified: boolean; whyNot: string[]; checks: ReportedCheck[] };

/** The last `lines` lines of a text. */
const lastLines = (text: string, lines: number) => text.replace(/\s+$/, "").split(/\r?\n/).slice(-lines).join("\n");

const anyFailing = (tests: FailingTests | undefined): tests is FailingTests =>
  tests !== undefined && tests.new.length + tests.preexisting.length + tests.known.length > 0;

/** The verdict as `checks_reported` records it. Pure. */
export function reportedVerdict(found: Pick<Verdict, "verified" | "whyNot" | "checks">): ReportedVerdict {
  return {
    verified: found.verified,
    whyNot: found.whyNot,
    checks: found.checks.map((check) => {
      const tail = check.outcome !== "pass" && check.latest?.tail ? lastLines(check.latest.tail, NOTICE_TAIL_LINES) : "";
      const tests = check.tests;
      return {
        name: check.name,
        required: check.required,
        outcome: check.outcome,
        words: check.words,
        ...(check.reused ? { reused: true as const } : {}),
        ...(tail ? { tail } : {}),
        ...(check.outcome !== "pass" && anyFailing(tests) ? { tests } : {}),
      };
    }),
  };
}

/** Names, at most `NOTICE_TESTS` of them, the rest counted. */
function listed(names: readonly string[]): string {
  const shown = names.slice(0, NOTICE_TESTS).join("; ");
  return names.length > NOTICE_TESTS ? `${shown}; and ${names.length - NOTICE_TESTS} more` : shown;
}

/** One check that did not pass, as the notice says it: its words, then its failing tests by class, or else its output's end. */
function checkLines(check: ReportedCheck): string[] {
  const lines = [`- ${check.words}${check.required ? "" : " (not required)"}`];
  const tests = check.tests;
  if (anyFailing(tests)) {
    if (tests.new.length) lines.push(`  failing tests, new: ${listed(tests.new)}`);
    if (tests.preexisting.length) lines.push(`  failing tests, already failing at start: ${listed(tests.preexisting)}`);
    if (tests.known.length) lines.push(`  failing tests, known: ${listed(tests.known)}`);
  } else if (check.tail) {
    lines.push(...check.tail.split("\n").map((line) => `    ${line}`));
  }
  return lines;
}

/**
 * The notice the model is sent: one line when every check passes, else that line and each check that did
 * not, by name, with its failing tests or the last lines of its output. Pure.
 */
export function checksNoticeText(reported: ReportedVerdict): string {
  const passing = reported.checks.filter((check) => check.outcome === "pass");
  const rest = reported.checks.filter((check) => check.outcome !== "pass");
  const count = rest.length === 0 ? `all ${passing.length} pass` : `${passing.length} of ${reported.checks.length} pass`;
  const which = passing.length > 0 && rest.length > 0 ? ` (${passing.map((check) => check.name).join(", ")})` : "";
  const reused = passing.filter(check => check.reused).map(check => check.name);
  const intro = reused.length ? "Quartermaster checks (previous pass reused: " + reused.join(", ") + ")" : "Quartermaster ran the project's checks on the files as they are now";
  const first = `${intro}: ${count}${which}; ${reported.verified ? "verified" : "not verified"}.`;
  if (rest.length === 0) return first;
  const lines = [first, ...rest.flatMap(checkLines)];
  if (rest.some((check) => check.outcome === "fail-preexisting" || (check.tests?.preexisting.length ?? 0) > 0)) {
    lines.push("A failure already there when the session started was not caused by your changes.");
  }
  return lines.join("\n");
}

/** The quiet line the Exchange and `qm run` show for it: "Checks told to the model: not verified (typecheck failed (new))". Pure. */
export function checksReportedWords(reported: Pick<ReportedVerdict, "verified" | "whyNot" | "boost">): string {
  const words = reported.verified ? "Checks told to the model: verified" : `Checks told to the model: not verified (${reported.whyNot.join("; ")})`;
  return reported.boost ? words + " · thinking " + reported.boost.from + " → " + reported.boost.to + " for this turn" : words;
}

/** A `checks_reported` event's verdict, read back from a record; undefined when it is not one. */
export function reportedOf(event: SessionEvent): ReportedVerdict | undefined {
  if (event.type !== "checks_reported") return undefined;
  const found = event.verdict as Partial<ReportedVerdict> | undefined;
  if (!found || typeof found.verified !== "boolean" || !Array.isArray(found.checks)) return undefined;
  return { ...(found.boost ? { boost: found.boost } : {}), verified: found.verified, whyNot: Array.isArray(found.whyNot) ? found.whyNot.map(String) : [], checks: found.checks as ReportedCheck[] };
}

/**
 * Whether a record has check results the model has not been told (a continued session sends them at its
 * next turn): a check run other than the baseline after the last `checks_reported`. Pure.
 */
export function reportDueIn(events: readonly SessionEvent[]): boolean {
  let due = false;
  for (const event of events) {
    if (event.type === "checks_reported") due = false;
    else if (event.type === "check_run" && event.baseline !== true) due = true;
  }
  return due;
}
