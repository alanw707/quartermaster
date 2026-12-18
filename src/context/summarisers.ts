import { hasDiagnostic } from "./evidence.ts";
import type { AgentToolResult } from "@mariozechner/pi-agent-core";
import type { PreviewInput, PreviewRule, Shown } from "./preview-types.ts";

/**
 * Summarisers (milestone 7B, ticket 03): preview rules that show the model the
 * evidence in a command's output instead of its log. A test run becomes its
 * counts and its failures; a type check, its errors by file; `git status`, its
 * paths by state; an install, its result, warnings and errors. Repeated lines
 * collapse to one with a count. The whole output is in the Output Store, and
 * every summary says where.
 *
 * Each is a rule in milestone seven's sense: pure, so a replay reproduces it,
 * and switchable, by the `summarisers` setting for new sessions and by
 * `qm replay --on`. None is in the default rules: whether to adopt them is
 * decided by measurement.
 *
 * A summariser answers only when it is sure. It decides by the command that
 * ran and by recognising the output's shape; an output it does not recognise,
 * a failure whose lines it cannot find, or a summary not much shorter than the
 * output passes unchanged to the next rule.
 */

type Content = AgentToolResult<unknown>["content"];

/** A summary must be at most this share of the output, and save at least `MIN_SAVED` characters, or the output passes. */
const MAX_SHARE = 0.7;
const MIN_SAVED = 200;

const count = (n: number, noun: string, plural = `${noun}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? noun : plural}`;

/** The text of a result's text blocks, run together as the store keeps it (preview.ts `textOf`; not imported, as preview.ts imports this file). */
const textOf = (content: Content) => content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const plain = (line: string) => line.replace(ANSI, "").replace(/\r$/, "");

/** The closing line of every summary: what it is, and where the whole is, in the words of the other rules' notices. */
const notice = (what: string, path: string) => `[Summary of ${what} The whole output is in ${path}: search it with grep, or read it.]`;

/**
 * The command a shell call ran: the shell's own call, or one made through the
 * lookup (`use_tool` with `{ name: "shell", arguments }`, ADR-0014).
 */
export function commandOf(toolName: string, args: unknown): string | undefined {
  const asked = (args ?? {}) as { command?: unknown; name?: unknown; arguments?: unknown };
  if (toolName === "use_tool" && asked.name === "shell") return commandOf("shell", asked.arguments);
  if (toolName !== "shell") return undefined;
  return typeof asked.command === "string" ? asked.command : undefined;
}

/** Steps of a command line that print nothing of their own: changing folder, setting a variable. */
const QUIET_STEP = /^(?:cd|chdir|pushd|popd|Set-Location|sl|Push-Location|Pop-Location)(?:\s|$)|^\$env:\w+\s*=|^export\s+\w+=|^set\s+\w+=/i;

/**
 * Whether `command` runs one command matching `pattern` and nothing else that
 * prints: `cd app && bun test` does, `bun run typecheck; bun test` does not,
 * since a summary of the one would hide the other's output. A pipe reshapes
 * the output, so a piped command never counts.
 */
export function runsOnly(command: string, pattern: RegExp): boolean {
  if (/(?<!\|)\|(?!\|)/.test(command)) return false;
  const steps = command
    .split(/&&|\|\||;|\r?\n/)
    .map((step) => step.trim())
    .filter(Boolean);
  const matching = steps.filter((step) => pattern.test(step));
  return matching.length === 1 && steps.every((step) => pattern.test(step) || QUIET_STEP.test(step));
}

/** A shell report (src/tools/shell.ts): the exit code, then stdout, then stderr after a `[stderr]` line. */
type Report = { exitCode: number; out: string[]; err: string[] };

/** The shell's report in `text`, its lines without colour codes or carriage returns; undefined for anything else (a job's, a timeout's). */
function reportOf(text: string): Report | undefined {
  const first = /^Exit code: (-?\d+)\r?\n/.exec(text);
  if (!first) return undefined;
  const lines = text.slice(first[0].length).split("\n").map(plain);
  // The blank line the report puts after the exit code.
  if (lines[0] === "") lines.shift();
  if (lines.at(-1) === "") lines.pop();
  const marker = lines.indexOf("[stderr]");
  return {
    exitCode: Number(first[1]),
    out: marker === -1 ? lines : lines.slice(0, marker),
    err: marker === -1 ? [] : lines.slice(marker + 1),
  };
}

/** The rule's answer, or undefined when the summary is not worth it: over the cap, or not much shorter than the output. */
function answer(input: PreviewInput, full: string, text: string, reason: string, summary: Record<string, unknown>): Shown | undefined {
  if (text.length > input.cap) return undefined;
  if (text.length > full.length * MAX_SHARE || full.length - text.length < MIN_SAVED) return undefined;
  const others = input.content.filter((block) => block.type !== "text");
  return { content: [{ type: "text", text }, ...others], reason, details: { summary } };
}

/** The shell's command and report for a summariser of commands matching `pattern`; undefined when this result is not one. */
function shellRun(input: PreviewInput, pattern: RegExp): { full: string; report: Report } | undefined {
  const command = commandOf(input.toolName, input.args);
  if (command === undefined || !runsOnly(command, pattern)) return undefined;
  const full = textOf(input.content);
  const report = reportOf(full);
  return report ? { full, report } : undefined;
}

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

// ---------------------------------------------------------------- install

const INSTALL =
  /(?:^|\s)(?:bun(?:\.exe)?\s+(?:install|i|add|a|remove|rm|update)|npm(?:\.cmd)?\s+(?:install|i|ci|add|uninstall|un|remove|rm|update|up))(?:\s|$)/;
const WARNINGS_SHOWN = 20;

/** Lines an install prints that the summary leaves out: progress, one line per package, npm's advice. Its counts are kept. */
const INSTALL_NOISE = [
  /^bun (?:install|add|remove|update|i|a|rm) v\d/,
  /^[+-] \S+@\S+/,
  /^- \S+$/,
  /^installed \S+@\S+/,
  /^\s+- \S+$/,
  /^Resolving dependencies$/,
  /^Resolved, downloaded and extracted \[\d+\]$/,
  /^Saved lockfile$/,
  /^done$/,
  /^\d+ packages? (?:is|are) looking for funding$/,
  /^\s+run `npm fund` for details$/,
  /^found 0 vulnerabilities$/,
  /^To address (?:all )?issues/,
  /^\s+npm audit fix/,
  /^Some issues need review, and may require choosing$/,
  /^a different dependency\.$/,
  /^Run `npm audit` for details\.$/,
  /^npm notice /,
];
/** The line that says what an install did: bun's, or npm's. */
const BUN_RESULT = /^(?:\d+ packages? installed|Checked \d+ installs?|Removed: \d+|\d+ packages? removed|Blocked \d+ postinstalls?)/;
const NPM_RESULT = /^(?:(?:added|removed|changed) \d+ packages?|up to date, audited \d+ packages?|\d+ (?:low |moderate |high |critical )?vulnerabilit)/;
const INSTALL_WARNING = /^(?:warn: |npm warn |npm WARN )/;
const INSTALL_ERROR = /^(?:error: |npm error |npm ERR! )/;

/**
 * `bun install`, `bun add`, `npm install`, `npm ci` and their kin: whether it
 * worked, what it says it installed, added, removed or changed, and its
 * warnings and errors. Progress, the line per package and npm's funding and
 * audit advice are left out; any other line is kept as it is.
 *
 * Passes when the output has no line saying what the install did and no
 * error, and when it failed with no error line to show.
 */
export const installRule: PreviewRule = {
  name: "install",
  show(input) {
    const run = shellRun(input, INSTALL);
    if (!run) return undefined;
    const { full, report } = run;
    const lines = [...report.out, ...report.err].filter((line) => line !== "");
    const results = lines.filter((line) => BUN_RESULT.test(line) || NPM_RESULT.test(line));
    const warnings = lines.filter((line) => INSTALL_WARNING.test(line));
    const errors = lines.filter((line) => INSTALL_ERROR.test(line));
    if (results.length === 0 && errors.length === 0) return undefined;
    if (report.exitCode !== 0 && errors.length === 0) return undefined;
    const noise = lines.filter((line) => INSTALL_NOISE.some((pattern) => pattern.test(line)));
    const packages = lines.filter((line) => /^[+-] \S+@\S+/.test(line) || /^installed \S+@\S+/.test(line)).length;
    const others = lines.filter((line) => !noise.includes(line) && !results.includes(line) && !warnings.includes(line) && !errors.includes(line));

    const out = [`Exit code: ${report.exitCode}`, "", ...results, ...others, ...warnings.slice(0, WARNINGS_SHOWN)];
    if (warnings.length > WARNINGS_SHOWN) out.push(`[... ${count(warnings.length - WARNINGS_SHOWN, "more warning")} ...]`);
    out.push(...errors);
    const outcome = report.exitCode === 0 ? "worked" : "failed";
    out.push("", notice(`an install that ${outcome}: ${count(noise.length, "line")} of progress, package names and advice left out.`, input.stored.path));
    const numbers: Record<string, number> = {};
    for (const line of results) for (const [, n, what] of line.matchAll(/(\d+) (?:packages? )?(installed|added|removed|changed|audited|vulnerabilit)/g)) numbers[what === "vulnerabilit" ? "vulnerabilities" : what!] = Number(n);
    const summary = { kind: "install", exitCode: report.exitCode, ...numbers, packagesNamed: packages, warnings: warnings.length, errors: errors.length };
    return answer(input, full, out.join("\n"), `an install that ${report.exitCode === 0 ? "worked" : "failed"}, summarised`, summary);
  },
};

// --------------------------------------------------------------- collapse

/** Identical lines in a row from which a run collapses. */
const RUN_LENGTH = 3;

/**
 * Any tool's text: each run of `RUN_LENGTH` or more identical lines in a row
 * becomes the line once, marked `[repeated N times]`. Blank lines are left as
 * they are. Not for `read`: a file's lines are what an edit must match.
 * Answers only when it saves a worthwhile amount and fits within the cap.
 */
export const collapseRule: PreviewRule = {
  name: "collapse",
  show(input) {
    const read = input.toolName === "read" || (input.toolName === "use_tool" && (input.args as { name?: unknown } | undefined)?.name === "read");
    if (read) return undefined;
    const full = textOf(input.content);
    const lines = full.split("\n");
    const out: string[] = [];
    let runs = 0;
    let collapsed = 0;
    for (let i = 0; i < lines.length; ) {
      let j = i;
      while (j + 1 < lines.length && lines[j + 1] === lines[i]) j++;
      const n = j - i + 1;
      const line = lines[i]!;
      if (n >= RUN_LENGTH && line.trim() !== "") {
        const cr = line.endsWith("\r") ? "\r" : "";
        out.push(`${line.slice(0, line.length - cr.length)} [repeated ${n} times]${cr}`);
        runs++;
        collapsed += n;
      } else out.push(...lines.slice(i, j + 1));
      i = j + 1;
    }
    if (runs === 0) return undefined;
    const text =
      out.join("\n") +
      `${full.endsWith("\n") ? "" : "\n"}\n[Repeated lines collapsed: ${count(runs, "run")} of identical lines, ${count(collapsed, "line")} in all, each shown once with its count. ` +
      `The whole output is in ${input.stored.path}: search it with grep, or read it.]`;
    return answer(input, full, text, `${count(collapsed, "repeated line")} collapsed`, { kind: "collapse", runs, lines: collapsed });
  },
};

// Large, successful shell reports otherwise travel in full on every later request.
// Keep complete lines and give a one-based offset into the exact stored report.
const SHELL_PREVIEW_CHARS = 4800;


/** Preserve diagnostic lines and adjacent context even when the hard cap rules out sending the entire report. */
function diagnosticExcerpt(input: PreviewInput, full: string): Shown | undefined {
  const lines = full.split("\n");
  const indices = new Set<number>([0]);
  const add = (i: number) => { if (i >= 0 && i < lines.length) indices.add(i); };
  for (let i = 0; i < lines.length; i++) {
    if (hasDiagnostic(lines[i]!)) add(i);
  }
  if (indices.size === 1) return undefined;
  const hits = [...indices].slice(1);
  for (const i of hits) { add(i - 1); add(i + 1); add(i + 2); }
  for (let i = lines.length - 8; i < lines.length; i++) add(i);
  const footer = "\n[Diagnostic excerpt. Read " + input.stored.path + " by line number for the full report.]";
  let remaining = input.cap - footer.length;
  const kept = new Map<number, string>();
  for (const i of indices) {
    const line = (i ? (i + 1) + " | " : "") + lines[i]!;
    const shown = line.length > 1200 ? line.slice(0, 1199) + "…" : line;
    if (shown.length + 1 > remaining) continue;
    kept.set(i, shown);
    remaining -= shown.length + 1;
  }
  if (!kept.has(0) || !hits.some(i => kept.has(i))) return undefined;
  const text = [...kept.keys()].sort((a,b) => a-b).map(i => kept.get(i)).join("\n") + footer;
  return { content: [{ type: "text", text }], reason: "diagnostics from an oversized shell report",
    details: { summary: { kind: "diagnostics", lines: kept.size } } };
}

export const shellPreviewRule: PreviewRule = {
  name: "shell-preview",
  show(input) {
    const command = commandOf(input.toolName, input.args);
    if (command === undefined || input.content.some(b => b.type !== "text")) return undefined;
    const full = textOf(input.content);
    if (full.length > input.cap && /^Exit code: -?\d+/.test(full)) return diagnosticExcerpt(input, full);
    if (input.isError || (input.details as { exitCode?: number })?.exitCode !== 0) return undefined;
    const call = input.args as { arguments?: { head?: number; tail?: number }; head?: number; tail?: number };
    const args = input.toolName === "use_tool" ? call.arguments! : call;
    if (args.head !== undefined || args.tail !== undefined) return undefined;
    // Tests and builds need more room for evidence when no specialised rule matched.
    const budget = /^\s*(?:(?:bun|npm|pnpm|yarn)(?:\.exe)?\s+(?:run\s+)?)?(?:test|pytest|jest|vitest|check)\b/i.test(command) ? 8000
      : /^\s*(?:(?:bun|npm|pnpm|yarn|cargo|dotnet)(?:\.exe)?\s+(?:run\s+)?)?(?:build|tsc|typecheck|compile)\b/i.test(command) ? 6400 : SHELL_PREVIEW_CHARS;
    if (full.length <= budget || !full.startsWith("Exit code: 0\n\n") || full.includes("[stderr]")) return undefined;
    const room = budget / 2;
    const start = full.lastIndexOf("\n", room - 1) + 1;
    const end = full.indexOf("\n", full.length - room) + 1;
    if (start <= "Exit code: 0\n\n".length || end <= start || end >= full.length) return undefined;
    const middle = full.slice(start, end);
    if (hasDiagnostic(middle)) return undefined;
    const head = full.slice(0, start);
    const offset = head.split("\n").length;
    const omitted = middle.split("\n").length - 1;
    const marker = "[Lines " + offset + "–" + (offset + omitted - 1) + " omitted. Read " + input.stored.path +
      " with offset " + offset + " and a small limit, or search it with grep.]";
    return answer(input, full, head + marker + "\n" + full.slice(end),
      "successful shell output shortened by " + count(omitted, "line"),
      { kind: "shell-preview", exitCode: 0, offset, omitted });
  },
};

// Preview only known structures. Leave failed calls, explicit slices and
// non-text results to their original rules. Preserve every JSON lexeme, even
// duplicate keys and integers that would be rounded by JSON.stringify.
export const evidenceRule: PreviewRule = {
  name: "evidence",
  show(input) {
    if (input.isError || input.content.some(b => b.type !== "text")) return;
    const exitCode = (input.details as { exitCode?: unknown } | undefined)?.exitCode;
    if (typeof exitCode === "number" && exitCode !== 0) return;
    const first = input.content[0];
    const full = input.content.length === 1 && first?.type === "text" ? first.text : textOf(input.content);
    if (full.length < 1600 || full.length > 2_000_000) return;
    const via = input.toolName === "use_tool" ? input.args as { name?: string; arguments?: unknown } : undefined;
    const tool = via?.name ?? input.toolName;
    const args = (via?.arguments ?? input.args) as { head?: number; tail?: number };
    if (typeof tool !== "string" || args?.head !== undefined || args?.tail !== undefined) return;
    let text: string, kind: string;
    if (tool === "delegate" && full.startsWith("## Job ")) {
      // Only elide unchanged context inside generated unified diffs. Preserve
      // findings, open questions, checks, paths, hunks and every changed line.
      let fence = "", hunk = false, omitted = 0, changes = false;
      const lines = full.split("\n");
      text = lines.filter(line => {
        if (!fence) {
          if (line.startsWith("## ")) changes = false;
          if (line.trimEnd() === "### Changes") changes = true;
          if (changes) fence = /^(\x60{3,})diff\r?$/.exec(line)?.[1] ?? "";
        } else if (line.trimEnd() === fence) { fence = ""; hunk = false; }
        else if (line.startsWith("diff --git ")) hunk = false;
        else if (line.startsWith("@@ ")) hunk = true;
        else if (hunk && line.startsWith(" ")) { omitted++; return false; }
        return true;
      }).join("\n");
      if (!omitted || fence) return;
      kind = omitted + " unchanged diff lines omitted";
    } else {
      const prefix = tool === "shell" ? /^Exit code: 0\r?\n(?:\r?\n)?/.exec(full)?.[0] : "";
      if (prefix === undefined || (tool !== "shell" && !tool.startsWith("mcp__"))) return;
      const body = full.slice(prefix.length);
      if (/^\s*[\[{]/.test(body)) {
        let data: unknown;
        try { data = JSON.parse(body); } catch { return; }
        text = prefix + body.replace(/"(?:[^"\\]|\\.)*"|\s+/g, s => s.startsWith('"') ? s : "");
        kind = "JSON whitespace removed";
        // Factor repeated object keys only when a byte comparison proves the
        // round trip preserved numbers, duplicate keys, escapes and key order.
        if (Array.isArray(data) && data.length >= 8 && data.length <= 10_000 &&
            data[0] && typeof data[0] === "object" && !Array.isArray(data[0])) {
          const columns = Object.keys(data[0]);
          const keys = JSON.stringify(columns);
          if (columns.length && data.every(row => row && typeof row === "object" &&
              !Array.isArray(row) && JSON.stringify(Object.keys(row)) === keys)) {
            try {
              if (prefix + JSON.stringify(data) === text) {
                const table = prefix + JSON.stringify({ columns, rows: data.map(row => Object.values(row)) });
                if (table.length < text.length) { text = table; kind = "JSON array shown as columns and rows"; }
              }
            } catch { return; } // Deeply nested JSON cannot always be serialized.
          }
        }
      } else {
        if (tool !== "shell" || !body.includes("(pass) ") || body.includes("[stderr]")) return;
        // Group long runs of successful test events only. Preserve all other
        // lines verbatim, including failures from commands that exited zero.
        let removed = 0;
        const out: string[] = [];
        const lines = full.split("\n");
        for (let i = 0; i < lines.length;) {
          const first = i;
          while (i < lines.length && /^\(pass\) .+ \[[\d.]+ms\]$/.test(plain(lines[i]!))) i++;
          if (i - first >= 6) {
            removed += i - first;
            out.push("[" + (i-first) + " passed tests, lines " + (first+1) + "-" + i + "]");
          } else out.push(...lines.slice(first, i));
          if (i < lines.length) out.push(lines[i++]!);
        }
        if (!removed) return;
        text = out.join("\n");
        kind = "passing tests grouped";
      }
    }
    return answer(input, full, text + "\n" + notice(kind + ".", input.stored.path), kind, { kind: "evidence" });
  },
};

/** The summarisers, by name, in the order the setting's documentation lists them. */
export const SUMMARISERS: Record<string, PreviewRule> = {
  [bunTestRule.name]: bunTestRule,
  [tscRule.name]: tscRule,
  [gitStatusRule.name]: gitStatusRule,
  [installRule.name]: installRule,
  [collapseRule.name]: collapseRule,
  [shellPreviewRule.name]: shellPreviewRule,
};

export const SUMMARISER_NAMES = Object.keys(SUMMARISERS);
// The session selects evidence separately for validated defaults or explicit lists.
export const AVAILABLE_SUMMARISERS = [...SUMMARISER_NAMES, evidenceRule.name];

/**
 * `rules` with the summarisers `names` added, in the order named: after
 * `slice` and any summarisers already there, since a head or tail the call
 * asked for wins, and before the rules that shorten what is left (`outline`,
 * `preview`, `cap`). A name already in `rules` is not added twice.
 */
export function withSummarisers(rules: readonly string[], names: readonly string[]): string[] {
  const adding = names.filter((name, i) => !rules.includes(name) && names.indexOf(name) === i);
  const sliceAt = rules.indexOf("slice");
  const laterAt = rules.findIndex((rule) => rule === "outline" || rule === "preview" || rule === "cap");
  let at = sliceAt !== -1 ? sliceAt + 1 : laterAt !== -1 ? laterAt : rules.length;
  while (at < rules.length && SUMMARISERS[rules[at]!]) at++;
  return [...rules.slice(0, at), ...adding, ...rules.slice(at)];
}
