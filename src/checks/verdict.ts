import type { SessionEvent } from "../record.ts";
import type { CheckConfig } from "./config.ts";
import { fileStateOf, isCheckRun, lastKnownHead, type CheckRunEvent } from "./events.ts";

/**
 * The verdict (milestone nine, ticket 02; ADR-0022): what the record says of
 * each check on the files as they are now, and whether the change is
 * **verified**. Pure: a function of the record's events.
 *
 * Each configured check is classed by its latest `check_run` (a baseline run
 * counts as one) and its baseline, in this order:
 *
 *   - `skipped`: never run, or its latest run was denied at the permission prompt or interrupted;
 *   - `missing`: its command was not found;
 *   - `stale`: it ran on another file state (a file changed, or HEAD moved, since);
 *   - `timeout`: it ran past its timeout;
 *   - `pass`: exit code 0;
 *   - `fail-known`: it failed, and `checks.knownFailures` names it;
 *   - `fail-preexisting`: it failed, and it failed (or timed out) on the starting state too;
 *   - `fail-new`: it failed, and it passed on the starting state or has no baseline.
 *
 * **Verified**: there is a required check, and every required check is `pass`
 * or `fail-known`. A check with `required: false` never stops it.
 */

export const CHECK_OUTCOMES = ["pass", "fail-new", "fail-known", "fail-preexisting", "timeout", "skipped", "missing", "stale"] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

export type CheckVerdict = {
  name: string;
  command: string;
  required: boolean;
  outcome: CheckOutcome;
  /** The outcome in words, as the footer and `qm verify` say it: "typecheck failed (new)". */
  words: string;
  /** Its latest run, a baseline run included; absent when it never ran. */
  latest?: CheckRunEvent;
  /** Its run on the starting state, if any. */
  baseline?: CheckRunEvent;
};

export type Verdict = {
  checks: CheckVerdict[];
  verified: boolean;
  /** Why not, one phrase each, in check order: empty when verified. */
  whyNot: string[];
  /** The file state now, as the latest results are compared with. */
  fileState: string;
};

export type VerdictOptions = {
  /** The checks to judge; by default the session's, as `session_start.settings.checks.list` recorded them. */
  checks?: readonly CheckConfig[];
  /** The checks known to fail; by default `session_start.settings.checks.knownFailures`. */
  knownFailures?: readonly string[];
  /** HEAD now; by default the last the record knows of (`lastKnownHead`). */
  head?: string | null;
};

/** What `session_start` recorded of the checks settings. */
function recordedChecks(events: readonly SessionEvent[]): { list: CheckConfig[]; knownFailures: string[] } {
  const start = events.find((event) => event.type === "session_start");
  const checks = (start?.settings as { checks?: { list?: unknown; knownFailures?: unknown } } | undefined)?.checks;
  return {
    list: Array.isArray(checks?.list) ? (checks.list as CheckConfig[]) : [],
    knownFailures: Array.isArray(checks?.knownFailures) ? checks.knownFailures.map(String) : [],
  };
}

const failed = (run: CheckRunEvent | undefined) => run !== undefined && (run.timedOut === true || (typeof run.exitCode === "number" && run.exitCode !== 0));

const WORDS: Record<CheckOutcome, string> = {
  pass: "passed",
  "fail-new": "failed (new)",
  "fail-known": "failed (known)",
  "fail-preexisting": "failed (already failing at start)",
  timeout: "timed out",
  skipped: "not run",
  missing: "command not found",
  stale: "stale",
};

/** An outcome in words, after the check's name. */
export const outcomeWords = (outcome: CheckOutcome): string => WORDS[outcome];

/** The verdict on the record's events. */
export function verdict(events: readonly SessionEvent[], options: VerdictOptions = {}): Verdict {
  const recorded = recordedChecks(events);
  const configured = options.checks ?? recorded.list;
  const known = new Set(options.knownFailures ?? recorded.knownFailures);
  const fileState = fileStateOf(events, options.head !== undefined ? options.head : lastKnownHead(events));
  const runs = events.filter(isCheckRun);
  const checks = configured.map((check): CheckVerdict => {
    const mine = runs.filter((run) => run.name === check.name);
    const latest = mine.at(-1);
    const baseline = mine.findLast((run) => run.baseline === true);
    const outcome: CheckOutcome =
      latest === undefined || latest.skipped !== undefined
        ? "skipped"
        : latest.missing
          ? "missing"
          : latest.fileState !== fileState
            ? "stale"
            : latest.timedOut
              ? "timeout"
              : latest.exitCode === 0
                ? "pass"
                : known.has(check.name)
                  ? "fail-known"
                  : failed(baseline)
                    ? "fail-preexisting"
                    : "fail-new";
    return {
      name: check.name,
      command: check.command,
      required: check.required,
      outcome,
      words: `${check.name} ${WORDS[outcome]}`,
      ...(latest ? { latest } : {}),
      ...(baseline ? { baseline } : {}),
    };
  });
  const required = checks.filter((check) => check.required);
  const blocking = required.filter((check) => check.outcome !== "pass" && check.outcome !== "fail-known");
  const whyNot =
    configured.length === 0 ? ["no checks configured"] : required.length === 0 ? ["no required checks"] : blocking.map((check) => check.words);
  return { checks, verified: whyNot.length === 0, whyNot, fileState };
}
