import type { PreviewRule } from "./preview-types.ts";
import { count, notice, answer, shellRun, commandOf } from "./summariser-helpers.ts";

// ------------------------------------------------------------------ bun test

const BUN_TEST = /(?:^|[\s/\\])bun(?:\.exe)?\s+(?:run\s+)?test(?:\s|$)/;

/** Lines of one failure's error shown, and of its stack. */
const ERROR_LINES = 30;
const STACK_LINES = 2;
/** Failures shown with their errors; the rest are named. */
const FAILURES_SHOWN = 20;

const RAN = /^Ran (\d+) tests? across (\d+) files?\./;
const COUNT = /^\s*(\d+) (pass|fail|skip|todo|errors?|snapshots?|expect\(\) calls)\b/;
/** The counts' names in `details.summary`. */
const COUNT_NAMES: Record<string, string> = { error: "errors", errors: "errors", snapshot: "snapshots", snapshots: "snapshots", "expect() calls": "expects" };
const OUTCOME = /^\((pass|fail|skip|todo)\) /;
/** A test file's heading: `test\math.test.ts:`. */
const FILE_HEADING = /^[^\s(][^\s]*\.[cm]?[jt]sx?:$/;
const ERROR_START = /^(?:error(?::|$)|[A-Z]\w*(?:Error|Exception)\b)/;
const FRAME = /^\s*\d+ \|/;
const CARET = /^\s*\^\s*$/;
const STACK = /^\s+at /;

/** One failing test's lines: where it failed, its error and the first of its stack. Undefined when its error cannot be found. */
function failureOf(block: string[]): string[] | undefined {
  const start = block.findIndex((line) => ERROR_START.test(line));
  if (start === -1) return undefined;
  const shown: string[] = [];
  // The line of the test the error points at, and its caret, from the code frame before the error.
  const frame = block.slice(0, start);
  const caret = frame.length > 0 && CARET.test(frame.at(-1)!) ? frame.at(-1)! : undefined;
  const at = frame.slice(0, caret ? -1 : undefined).findLast((line) => FRAME.test(line));
  if (at) shown.push(at, ...(caret ? [caret] : []));
  const error = block.slice(start);
  while (error.at(-1) === "") error.pop();
  let stack = 0;
  let left = 0;
  for (const line of error) {
    if (STACK.test(line) && ++stack > STACK_LINES) left++;
    else if (shown.length >= ERROR_LINES) left++;
    else shown.push(line);
  }
  if (left > 0) shown.push(`[... ${count(left, "more line")} of this error ...]`);
  return shown;
}

/**
 * `bun test`: the exit code, the counts and the files line, and each failing
 * test with its error (the line it failed at, the assertion, expected and
 * received, the first lines of its stack). The tests' own output, the code
 * frames and the rest of each stack are left out. A run that passed becomes
 * its counts.
 *
 * Passes unless every failure the counts announce is found with its error,
 * and when the run had errors outside the tests (a file that would not load).
 */
export const bunTestRule: PreviewRule = {
  name: "bun-test",
  show(input) {
    const run = shellRun(input, BUN_TEST);
    if (!run) return undefined;
    const { full, report } = run;
    const lines = [...report.out, ...report.err];
    const ranAt = lines.findIndex((line) => RAN.test(line));
    if (ranAt === -1 || lines.findLastIndex((line) => RAN.test(line)) !== ranAt) return undefined;
    if (lines.some((line) => /^# Unhandled error/.test(line))) return undefined;
    let countsAt = ranAt;
    while (countsAt > 0 && COUNT.test(lines[countsAt - 1]!)) countsAt--;
    const counts: Record<string, number> = {};
    for (const line of lines.slice(countsAt, ranAt)) {
      const [, n, what] = COUNT.exec(line)!;
      counts[COUNT_NAMES[what!] ?? what!] = Number(n);
    }
    const failed = counts.fail ?? 0;
    if ((counts.errors ?? 0) > 0) return undefined;
    if (report.exitCode !== 0 && failed === 0) return undefined;
    const ran = RAN.exec(lines[ranAt]!)!;

    // Each `(fail)` line closes its test's block, which began after the last outcome or file heading.
    const failures: { file: string | undefined; name: string; lines: string[] }[] = [];
    let file: string | undefined;
    let blockStart = 0;
    for (let i = 0; i < countsAt; i++) {
      const line = lines[i]!;
      // Bun sometimes repeats the failure names just before its counts. Only skip
      // a complete, exact recap of failures whose error blocks we already saw.
      if (/^\d+ tests? failed:$/.test(line)) {
        const recap = lines.slice(i + 1, countsAt).filter(Boolean);
        if (Number.parseInt(line, 10) !== failed || failures.length !== failed ||
            recap.length !== failed || recap.some((name, j) => name !== failures[j]!.name)) return undefined;
        break;
      }
      if (FILE_HEADING.test(line)) {
        file = line;
        blockStart = i + 1;
      } else if (line === "[stderr]") blockStart = i + 1;
      else if (OUTCOME.test(line)) {
        if (line.startsWith("(fail) ")) {
          const shown = failureOf(lines.slice(blockStart, i));
          // A failure whose error cannot be found is not summarised: it would be lost.
          if (!shown) return undefined;
          failures.push({ file, name: line, lines: shown });
        }
        blockStart = i + 1;
      }
    }
    if (failures.length !== failed) return undefined;

    const out = [`Exit code: ${report.exitCode}`, "", ...lines.slice(countsAt, ranAt + 1)];
    let heading: string | undefined;
    for (const failure of failures.slice(0, FAILURES_SHOWN)) {
      out.push("");
      if (failure.file && failure.file !== heading) out.push((heading = failure.file));
      out.push(failure.name, ...failure.lines);
    }
    const unshown = failures.slice(FAILURES_SHOWN);
    if (unshown.length > 0) out.push("", `[${count(unshown.length, "more failing test")}, by name; each error is in the whole output:]`, ...unshown.map((f) => f.name));
    const kept = failures.reduce((sum, f) => sum + 1 + f.lines.length, ranAt + 1 - countsAt);
    const left = lines.length - kept;
    const what =
      failed > 0
        ? `a bun test run: the counts, and each failing test with its error; ${count(left, "other line")} (the tests' own output, code frames, the rest of each stack) left out.`
        : `a bun test run that passed: the counts; ${count(left, "other line")} (the tests' own output) left out.`;
    out.push("", notice(what, input.stored.path));
    const summary = { kind: "bun-test", exitCode: report.exitCode, ...counts, tests: Number(ran[1]), files: Number(ran[2]), failuresShown: Math.min(failed, FAILURES_SHOWN) };
    return answer(input, full, out.join("\n"), failed > 0 ? `a bun test run with ${count(failed, "failure")}, summarised` : "a bun test run that passed, summarised", summary);
  },
};

// ------------------------------------------------------------------- tsc

const TSC = /(?:^|[\s/\\])(?:tsc|tsgo)(?:\.cmd|\.exe)?(?:\s|$)|(?:^|\s)(?:bun|npm|pnpm|yarn)(?:\.cmd|\.exe)?\s+(?:run\s+)?(?:typecheck|type-check|check-types|tsc)(?:\s|$)/;
const WATCH = /(?:^|\s)(?:--watch|-w)(?:\s|$)/;

/** Errors listed per file, and in all; every file is named with its count. */
const ERRORS_PER_FILE = 10;
const ERRORS_LISTED = 40;
const MESSAGE_CHARS = 240;

/** `src/a.ts(2,14): error TS2322: ...`, as tsc prints to a pipe. */
const TS_ERROR = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
/** `src/a.ts:2:14 - error TS2322: ...`, with `--pretty`. */
const TS_ERROR_PRETTY = /^(.+?):(\d+):(\d+) - error (TS\d+): (.*)$/;
/** An error of no file: `error TS5058: The specified path does not exist`. */
const TS_ERROR_GLOBAL = /^error (TS\d+): (.*)$/;
/** Lines around tsc's own that a type check prints: a package manager naming its script and its exit, tsc's totals. */
const TSC_OTHER = [/^$/, /^\$ /, /^> /, /^error: script ".*" exited with code \d+$/, /^npm (?:error|ERR!) /, /^Found \d+ errors?\b/, /^Errors\s+Files$/, /^\s+\d+\s+\S/];

/**
 * A type check: the error count, the errors grouped by file (line, column,
 * code, message), at most `ERRORS_PER_FILE` a file and `ERRORS_LISTED` in all,
 * every file named with its count. `--pretty`'s code frames are left out.
 * With no errors, one line.
 *
 * Passes when a line is not one a type check prints, or the check failed and
 * no error is found.
 */
export const tscRule: PreviewRule = {
  name: "tsc",
  show(input) {
    const command = commandOf(input.toolName, input.args);
    if (command !== undefined && WATCH.test(command)) return undefined;
    const run = shellRun(input, TSC);
    if (!run) return undefined;
    const { full, report } = run;
    const errors: { file: string; where: string; code: string; message: string[] }[] = [];
    let pretty = false;
    for (const line of [...report.out, ...report.err].map((line) => (line.trim() === "" ? "" : line))) {
      const located = TS_ERROR.exec(line) ?? TS_ERROR_PRETTY.exec(line);
      const global = located ? undefined : TS_ERROR_GLOBAL.exec(line);
      if (located) {
        if (TS_ERROR_PRETTY.test(line)) pretty = true;
        errors.push({ file: located[1]!, where: `${located[2]}:${located[3]}`, code: located[4]!, message: [located[5]!] });
      } else if (global) errors.push({ file: "(no file)", where: "", code: global[1]!, message: [global[2]!] });
      else if (/^\s/.test(line) && line.trim() !== "") {
        // A message's further lines, indented under it; with --pretty, frames and related places, left out.
        const last = errors.at(-1);
        if (last && !pretty && last.message.length < 3 && !/^\s+\d+\s/.test(line)) last.message.push(line.trim());
      } else if (pretty && /^\d+\s/.test(line)) continue;
      else if (!TSC_OTHER.some((pattern) => pattern.test(line))) return undefined;
    }
    if (report.exitCode !== 0 && errors.length === 0) return undefined;

    const byFile = new Map<string, typeof errors>();
    for (const error of errors) byFile.set(error.file, [...(byFile.get(error.file) ?? []), error]);
    const out = [`Exit code: ${report.exitCode}`, ""];
    if (errors.length === 0) out.push("No type errors.");
    else out.push(`${count(errors.length, "type error")} in ${count(byFile.size, "file")}.`);
    let listed = 0;
    for (const [file, found] of byFile) {
      out.push(`${file}: ${count(found.length, "error")}`);
      const room = Math.max(0, Math.min(ERRORS_PER_FILE, ERRORS_LISTED - listed));
      for (const error of found.slice(0, room)) {
        const message = error.message.join(" ");
        out.push(`  ${error.where ? `${error.where} ` : ""}${error.code} ${message.length <= MESSAGE_CHARS ? message : `${message.slice(0, MESSAGE_CHARS)}...`}`);
      }
      listed += Math.min(room, found.length);
      if (found.length > room) out.push(`  [... ${count(found.length - room, "more error")} in this file ...]`);
    }
    out.push("", notice(errors.length ? `a type check: the errors by file, at most ${ERRORS_PER_FILE} a file and ${ERRORS_LISTED} in all.` : "a type check that found no errors.", input.stored.path));
    const summary = { kind: "tsc", exitCode: report.exitCode, errors: errors.length, files: byFile.size, listed };
    return answer(input, full, out.join("\n"), errors.length ? `a type check with ${count(errors.length, "error")}, summarised` : "a clean type check, summarised", summary);
  },
};

// ------------------------------------------------------------- git status

const GIT_STATUS = /(?:^|\s)git(?:\.exe)?(?:\s+-[Cc]\s+\S+)*\s+status(?:\s|$)/;

/** Paths listed for each state; the rest are counted. */
const PATHS_PER_STATE = 15;

type State = "staged" | "unstaged" | "conflicted" | "untracked" | "ignored";
const STATE_HEADINGS: Record<string, State> = {
  "Changes to be committed:": "staged",
  "Changes not staged for commit:": "unstaged",
  "Unmerged paths:": "conflicted",
  "Untracked files:": "untracked",
  "Ignored files:": "ignored",
};
const STATE_NAMES: Record<State, string> = { staged: "Staged", unstaged: "Not staged", conflicted: "Conflicted", untracked: "Untracked", ignored: "Ignored" };
/** The long form's words for a change, as the short form's letters. */
const KIND_LETTERS: Record<string, string> = { modified: "M", "new file": "A", deleted: "D", renamed: "R", copied: "C", typechange: "T" };
const BRANCH_LINE = /^(?:On branch |HEAD detached (?:at|from) |Not currently on any branch)/;
const SHORT_ENTRY = /^([ MTADRCU?!])([ MTADRCU?!]) (.+)$/;
/** The long form's closing lines, which the counts say again. */
const STATUS_FOOTER = /^(?:no changes added to commit|nothing to commit|nothing added to commit but untracked files present)/;

/** The entries of `git status` in either form, and the lines about the branch; undefined when the output is not one. Pure; exported for its tests. */
export function statusOf(lines: string[]): { branch: string[]; entries: { state: State; code: string; path: string }[] } | undefined {
  const branch: string[] = [];
  const entries: { state: State; code: string; path: string }[] = [];
  const first = lines.find((line) => line !== "");
  if (first === undefined) return undefined;
  if (BRANCH_LINE.test(first)) {
    // The long form.
    let state: State | undefined;
    for (const line of lines) {
      if (line === "") continue;
      if (STATE_HEADINGS[line]) state = STATE_HEADINGS[line];
      else if (/^\s+\(.*\)$/.test(line) || STATUS_FOOTER.test(line)) continue;
      else if (line.startsWith("\t") && state) {
        const entry = line.slice(1);
        const kind = /^([a-z][a-z ]*):\s+(.+)$/.exec(entry);
        if (state === "untracked" || state === "ignored" || !kind) entries.push({ state, code: state === "untracked" ? "??" : state === "ignored" ? "!!" : "", path: entry });
        else entries.push({ state, code: KIND_LETTERS[kind[1]!] ?? kind[1]!, path: kind[2]! });
      } else {
        // The branch, ahead and behind, a merge or rebase in progress: kept as they are.
        branch.push(line);
        state = undefined;
      }
    }
    return { branch, entries };
  }
  // The short form, and porcelain v1: `XY path`, after an optional `## branch` line.
  for (const line of lines) {
    if (line === "") continue;
    if (line.startsWith("## ") && entries.length === 0 && branch.length === 0) {
      branch.push(line);
      continue;
    }
    const entry = SHORT_ENTRY.exec(line);
    if (!entry) return undefined;
    const [, x, y, path] = entry as unknown as [string, string, string, string];
    if (x === "?" && y === "?") entries.push({ state: "untracked", code: "??", path });
    else if (x === "!" && y === "!") entries.push({ state: "ignored", code: "!!", path });
    else if (x === "U" || y === "U" || (x === y && (x === "A" || x === "D"))) entries.push({ state: "conflicted", code: x + y, path });
    else {
      if (x !== " ") entries.push({ state: "staged", code: x, path });
      if (y !== " ") entries.push({ state: "unstaged", code: y, path });
    }
  }
  return { branch, entries };
}

/**
 * `git status`, long or short: the branch and how far it is ahead or behind,
 * then each state's count and its paths, at most `PATHS_PER_STATE` of each.
 * The hints (`use "git add"...`) are left out. Passes on a failed command and
 * on output that is not `git status`'s.
 */
export const gitStatusRule: PreviewRule = {
  name: "git-status",
  show(input) {
    const run = shellRun(input, GIT_STATUS);
    if (!run || run.report.exitCode !== 0) return undefined;
    const { full, report } = run;
    const status = statusOf(report.out);
    if (!status) return undefined;
    const out = [`Exit code: 0`, "", ...status.branch];
    const counts: Partial<Record<State, number>> = {};
    for (const state of Object.keys(STATE_NAMES) as State[]) {
      const found = status.entries.filter((entry) => entry.state === state);
      if (found.length === 0) continue;
      counts[state] = found.length;
      out.push(`${STATE_NAMES[state]}: ${found.length}`);
      for (const entry of found.slice(0, PATHS_PER_STATE)) out.push(`  ${entry.code ? `${entry.code} ` : ""}${entry.path}`);
      if (found.length > PATHS_PER_STATE) out.push(`  [... ${(found.length - PATHS_PER_STATE).toLocaleString("en-US")} more ...]`);
    }
    if (status.entries.length === 0) out.push("No changes.");
    // What git said on stderr (a warning) is kept as it is.
    if (report.err.length > 0) out.push("[stderr]", ...report.err);
    out.push("", notice(`git status: the branch, and the paths by state, at most ${PATHS_PER_STATE} of each.`, input.stored.path));
    return answer(input, full, out.join("\n"), `git status with ${count(status.entries.length, "changed path")}, summarised`, { kind: "git-status", ...counts });
  },
};
