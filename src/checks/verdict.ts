import type { SessionEvent } from "../record.ts";
import type { CheckConfig } from "./config.ts";
import { definitionHash, fileStateOf, isCheckRun, lastKnownHead, type CheckRunEvent } from "./events.ts";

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
 * Per test (ticket 04): a check whose format names its tests (`check_run.tests`) and that failed with
 * failing tests named has each failing test classed: `known` when `checks.knownFailures` names the check
 * or `check:test`; `preexisting` when it failed in the baseline run too (or the baseline failed naming no
 * tests); else `new`. The check is then `fail-new` if any test is new, else `fail-preexisting` if any is
 * already failing at start, else `fail-known`. A failure naming no test is judged by the check as above.
 *
 * **Verified**: there is a required check, and every required check is `pass`
 * or `fail-known`. A check with `required: false` never stops it.
 */

export const CHECK_OUTCOMES = ["pass", "fail-new", "fail-known", "fail-preexisting", "timeout", "skipped", "missing", "stale"] as const;
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number];

/** A check's failing tests by class (ticket 04): new, already failing at start, or known. */
export type FailingTests = { new: string[]; preexisting: string[]; known: string[] };

export type CheckVerdict = {
  name: string;
  command: string;
  required: boolean;
  outcome: CheckOutcome;
  /** The outcome in words, as the footer and `qm verify` say it: "typecheck failed (new)". */
  words: string;
  /** Its latest run, a baseline run included; absent when it never ran. */
  latest?: CheckRunEvent;
  /** A passing result covering later changes declared irrelevant by this check. */
  reused?: true;
  /** Its run on the starting state, if any. */
  baseline?: CheckRunEvent;
  /** Its failing tests by class (ticket 04), when it failed and its latest run named failing tests. */
  tests?: FailingTests;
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
  /** The file state now, when the caller already has it (`CheckLedger`); by default `fileStateOf` the events and `head`. */
  fileState?: string;
};

/** Continuations record their effective checks. Old continuations lack that snapshot. */
export function recordedChecks(events: readonly SessionEvent[]): { list: CheckConfig[]; knownFailures: string[] } {
  const start = events.find((event) => event.type === "session_start");
  const resume = events.findLast(event => event.type === "session_resumed" && event.checks);
  const checks = (resume?.checks ?? (start?.settings as { checks?: unknown } | undefined)?.checks) as
    { list?: unknown; knownFailures?: unknown } | undefined;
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

const failingNames = (run: CheckRunEvent | undefined): string[] | undefined =>
  Array.isArray(run?.tests) ? run.tests.filter((test) => !test.passed).map((test) => test.name) : undefined;

/**
 * A failed check's failing tests by class, when its latest run named some (ticket 04); undefined otherwise.
 * `checkKnown`: `knownFailures` names the whole check.
 */
export function failingTests(name: string, latest: CheckRunEvent, baseline: CheckRunEvent | undefined, known: ReadonlySet<string>): FailingTests | undefined {
  const failing = failingNames(latest);
  if (!failing || failing.length === 0) return undefined;
  // A baseline that failed without naming its tests leaves every failure as already there: never blamed on the session.
  const before = failingNames(baseline);
  const wasFailing = (test: string) => (before && before.length > 0 ? before.includes(test) : failed(baseline));
  const classes: FailingTests = { new: [], preexisting: [], known: [] };
  for (const test of failing) {
    if (known.has(name) || known.has(`${name}:${test}`)) classes.known.push(test);
    else if (wasFailing(test)) classes.preexisting.push(test);
    else classes.new.push(test);
  }
  return classes;
}

/** An outcome in words, after the check's name. */
export const outcomeWords = (outcome: CheckOutcome): string => WORDS[outcome];

/** Reuse only a proven pass, never a stale failure or an older result behind a later run. */
function freshness(events: readonly SessionEvent[], run: CheckRunEvent, check: CheckConfig, head: string | null, state: string) {
  const ordinary = run.fileState === state ? "current" : "stale";
  const rules = check.autoIgnore;
  if (!Array.isArray(rules) || !rules.length || run.exitCode !== 0 || run.skipped || run.missing || run.timedOut) return ordinary;
  if (run.head !== head) return "stale";
  const at = events.lastIndexOf(run);
  let changed = false;
  for (let i = at + 1; i < events.length; i++) {
    const event = events[i]!;
    if (["workspace", "head_moved", "restored", "session_resumed"].includes(event.type)) return "stale";
    // Shell scans can miss ignored files or edits outside Git. Never infer independence from their paths.
    if (event.type === "tool_call" && ["shell", "job"].includes(String(event.inner ?? event.name))) return "stale";
    if (event.type !== "file_changed") continue;
    if (event.by === "shell" || event.by === "job" || run.concurrentJob || !run.definitionHash) return "stale";
    if (typeof event.path !== "string" || !(event.after === null || typeof event.after === "string" && event.after.length > 0)) return "stale";
    const path = event.path.replaceAll("\\", "/");
    if (path.includes(":") || /[\0\r\n]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) return "stale";
    if (!rules.some(rule => {
      if (typeof rule !== "string") return false;
      const marker = rule.indexOf("**/*.");
      return marker < 0 ? path === rule : path.startsWith(rule.slice(0, marker)) && path.endsWith(rule.slice(marker + 4));
    })) return "stale";
    changed = true;
  }
  if (!changed) return ordinary;
  return run.fileState === fileStateOf(events.slice(0, at), head) ? "reused" : "stale";
}

/** The verdict on the record's events. */
export function verdict(events: readonly SessionEvent[], options: VerdictOptions = {}): Verdict {
  const recorded = recordedChecks(events);
  const configured = options.checks ?? recorded.list;
  const known = new Set(options.knownFailures ?? recorded.knownFailures);
  const head = options.head !== undefined ? options.head : lastKnownHead(events);
  const fileState = options.fileState ?? fileStateOf(events, head);
  const runs = events.filter(isCheckRun);
  const legacy = events.some(event => event.type === "session_resumed") ? [] : recorded.list;
  const checks = configured.map((check): CheckVerdict => {
    const mine = runs.filter((run) => run.name === check.name);
    const hash = definitionHash(check);
    const matches = (run: CheckRunEvent) => run.command === check.command && (run.definitionHash !== undefined
      ? run.definitionHash === hash
      : legacy.some(original => original.name === check.name && definitionHash(original) === hash));
    const last = mine.at(-1);
    const latest = last && matches(last) ? last : undefined;
    const baseline = mine.findLast(run => run.baseline === true && matches(run));
    const status = latest && freshness(events, latest, check, head, fileState);
    let outcome: CheckOutcome =
      last && !latest ? "stale" :
      latest === undefined || latest.skipped !== undefined
        ? "skipped"
        : latest.missing
          ? "missing"
          : status === "stale"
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
    // Per test (ticket 04): which tests fail, new, already failing or known, refine a failure.
    const tests = latest && (outcome === "fail-new" || outcome === "fail-known" || outcome === "fail-preexisting") ? failingTests(check.name, latest, baseline, known) : undefined;
    if (tests) outcome = tests.new.length > 0 ? "fail-new" : tests.preexisting.length > 0 ? "fail-preexisting" : "fail-known";
    return {
      name: check.name,
      command: check.command,
      required: check.required,
      outcome,
      words: `${check.name} ${WORDS[outcome]}`,
      ...(status === "reused" ? { reused: true as const } : {}),
      ...(latest ? { latest } : {}),
      ...(baseline ? { baseline } : {}),
      ...(tests ? { tests } : {}),
    };
  });
  const required = checks.filter((check) => check.required);
  const blocking = required.filter((check) => check.outcome !== "pass" && check.outcome !== "fail-known");
  const whyNot =
    configured.length === 0 ? ["no checks configured"] : required.length === 0 ? ["no required checks"] : blocking.map((check) => check.words);
  return { checks, verified: whyNot.length === 0, whyNot, fileState };
}
