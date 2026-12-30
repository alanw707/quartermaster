import { hasDiagnostic } from "./evidence.ts";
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

import { count, textOf, plain, notice, answer, shellRun, commandOf } from "./summariser-helpers.ts";
import { bunTestRule, tscRule, gitStatusRule } from "./command-summarisers.ts";
export { bunTestRule, tscRule, gitStatusRule, statusOf } from "./command-summarisers.ts";
export { commandOf, runsOnly } from "./summariser-helpers.ts";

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

const shellPreview = (name: string, maximum: boolean): PreviewRule => ({
  name,
  show(input) {
    const job = maximum && input.toolName === "job";
    if (input.content.some(b => b.type !== "text")) return undefined;
    const full = textOf(input.content);
    const completed = job ? /^Job \d+ \(([^\n]*)\): exit code 0 after \d+ s\.\n/.exec(full) : null;
    const command = completed?.[1] ?? commandOf(input.toolName, input.args);
    if (command === undefined) return undefined;
    if (full.length > input.cap && /^Exit code: -?\d+/.test(full)) return diagnosticExcerpt(input, full);
    if (input.isError || (input.details as { exitCode?: number })?.exitCode !== 0) return undefined;
    const call = (input.args ?? {}) as { arguments?: { head?: number; tail?: number }; head?: number; tail?: number };
    const args = input.toolName === "use_tool" ? call.arguments! : call;
    if (args.head !== undefined || args.tail !== undefined) return undefined;
    // Tests and builds need more room for evidence when no specialised rule matched.
    const budget = /^\s*(?:(?:bun|npm|pnpm|yarn)(?:\.exe)?\s+(?:run\s+)?)?(?:test|pytest|jest|vitest|check)\b/i.test(command) ? 8000
      : /^\s*(?:(?:bun|npm|pnpm|yarn|cargo|dotnet)(?:\.exe)?\s+(?:run\s+)?)?(?:build|tsc|typecheck|compile)\b/i.test(command) ? 6400 : maximum ? 2400 : SHELL_PREVIEW_CHARS;
    if (full.length <= budget || full.includes("[stderr]")) return undefined;
    const header = completed?.[0] ?? "Exit code: 0\n\n";
    if (!full.startsWith(header)) return undefined;
    // Leave space for the reference within the 70% size limit on short logs.
    const room = maximum && budget === 2400 ? Math.min(budget / 2, Math.floor(full.length / 4)) : budget / 2;
    const start = full.lastIndexOf("\n", room - 1) + 1;
    const end = full.indexOf("\n", full.length - room) + 1;
    if (start <= header.length || end <= start || end >= full.length) return undefined;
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
});

export const shellPreviewRule = shellPreview("shell-preview", false);
export const maximumShellRule = shellPreview("maximum-shell", true);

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
