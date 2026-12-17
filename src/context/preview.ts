import type { AgentToolResult } from "@mariozechner/pi-agent-core";
import { packCounters } from "./evidence.ts";
import { capResult } from "../tools/cap.ts";
import { asOp } from "../tools/file-op.ts";
import type { OutputStore, Stored } from "./output-store.ts";
import { SUMMARISERS, evidenceRule } from "./summarisers.ts";

/**
 * The preview step (milestone seven): what the model is shown of a new tool
 * result. It runs where the cap always ran, after extensions' `tool_result`
 * handlers and before the result is recorded, so what it chose is what the
 * record holds and the request rebuild needs nothing new (ADR-0003).
 *
 * The full text goes to the Output Store first. A rule then decides what the
 * model sees; it is pure and deterministic (no clock, no files), so a replay
 * over the store reaches the same answer. The session's rules are recorded in
 * `session_start.previewRules` and kept by a continued session, as its tools
 * are (ADR-0006).
 */

type Content = AgentToolResult<unknown>["content"];

/** What a rule is given: the full result, and what it needs to decide. */
export type PreviewInput = {
  content: Content;
  isError: boolean;
  /** The tool's own details, e.g. a shell command's `exitCode`. */
  details?: unknown;
  toolName: string;
  args: unknown;
  /** The session's tool output cap, in characters. */
  cap: number;
  /** Where the full text is kept. */
  stored: Stored;
};

/** A rule's answer: what the model is shown instead, and why. */
export type Shown = { content: Content; reason: string; details?: Record<string, unknown> };

export type PreviewRule = {
  name: string;
  /** Undefined when this rule has nothing to change: the next rule is asked. */
  show(input: PreviewInput): Shown | undefined;
};

/** Recorded on every text result as `details.shown`: which rule chose what the model saw, and where the whole is. */
export type ShownRecord = {
  rule: string;
  reason: string;
  sha256: string;
  chars: number;
  /** Where the whole was kept when the result was shown: a rule may have told the model, so a replay uses this path, wherever the store is now. */
  path: string;
};

/** The cap as it always was: the first `cap` characters, and a notice saying so (src/tools/cap.ts). */
export const capRule: PreviewRule = {
  name: "cap",
  show({ content, cap }) {
    const capped = capResult({ content, details: {} }, cap);
    if (!capped) return undefined;
    return { content: capped.content, reason: `over the cap of ${cap} characters`, details: capped.details as Record<string, unknown> };
  },
};

/** Lines of the start and of the end shown of an output over the cap: more of the end when it failed, where the error is. */
const HEAD_TAIL = { ok: { head: 40, tail: 40 }, failed: { head: 20, tail: 80 } };

const count = (n: number, noun: string) => `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;

/** The first `lines` lines of `text`, within `chars` characters; cut inside a line only when one line alone is over. */
function headOf(text: string, lines: number, chars: number): string {
  let end = 0;
  for (let n = 0; n < lines && end < text.length; n++) {
    const next = text.indexOf("\n", end);
    const lineEnd = next === -1 ? text.length : next + 1;
    if (lineEnd > chars) return n === 0 ? text.slice(0, chars) : text.slice(0, end);
    end = lineEnd;
  }
  return text.slice(0, end);
}

/** The last `lines` lines of `text`, within `chars` characters, the same way from the end. */
function tailOf(text: string, lines: number, chars: number): string {
  let start = text.length;
  // A final newline belongs to the last line.
  let from = text.endsWith("\n") ? text.length - 1 : text.length;
  for (let n = 0; n < lines && start > 0; n++) {
    const previous = text.lastIndexOf("\n", from - 1);
    const lineStart = previous === -1 ? 0 : previous + 1;
    if (text.length - lineStart > chars) return n === 0 ? text.slice(text.length - chars) : text.slice(start);
    start = lineStart;
    from = previous === -1 ? 0 : previous;
  }
  return text.slice(start);
}

/** A `read` call that named a range: its result is lines the model chose, not a whole file. */
const ranged = (args: unknown) => {
  const asked = (args ?? {}) as { offset?: unknown; limit?: unknown };
  return asked.offset !== undefined || asked.limit !== undefined;
};

/**
 * A text over the cap as its start and its end, the two sharing the cap, with
 * `notice` after them saying where the rest is.
 */
function ends(input: Pick<PreviewInput, "content" | "cap">, failed: boolean, notice: (full: string, lines: number) => string): Shown {
  const { content, cap } = input;
  const full = textOf(content);
  const share = failed ? HEAD_TAIL.failed : HEAD_TAIL.ok;
  // The two ends share the cap; the notices come on top of it, as the cap's own notice always did.
  const headRoom = Math.floor((cap * share.head) / (share.head + share.tail));
  const head = headOf(full, share.head, headRoom);
  // The end never overlaps the start.
  const tail = tailOf(full.slice(head.length), share.tail, cap - headRoom);
  const totalLines = full.split("\n").length - (full.endsWith("\n") ? 1 : 0);
  const left = full.length - head.length - tail.length;
  const text =
    head +
    `${head.endsWith("\n") || head === "" ? "" : "\n"}[... ${count(left, "character")} not shown ...]\n` +
    tail +
    `${tail.endsWith("\n") || tail === "" ? "" : "\n"}\n${notice(full, totalLines)}`;
  const others = content.filter((block) => block.type !== "text");
  return {
    content: [{ type: "text", text }, ...others],
    reason: `over the cap of ${cap} characters${failed ? "; failed, so more of the end" : ""}`,
    details: { cut: { totalChars: full.length, keptChars: head.length + tail.length } },
  };
}

/**
 * An output over the cap, as its start and its end with the path to the whole
 * (milestone seven, ticket 03). The cap cut the end off, which is where a
 * failed build says why; this keeps both ends and loses nothing, since the
 * model can search or read the stored output.
 *
 * Not for a `read` of a whole file: a file's middle matters as much as its
 * ends. That is the rule `outline`'s, in the sessions that have it; in a
 * session from before, whose `read` takes no range, it stays the cap's. A
 * ranged read over the cap is shortened here, and told to ask for less.
 */
export const previewRule: PreviewRule = {
  name: "preview",
  show({ content, isError, details, toolName, args, cap, stored }) {
    const read = toolName === "read";
    if (read && !ranged(args)) return undefined;
    if (textOf(content).length <= cap) return undefined;
    const exitCode = (details as { exitCode?: unknown } | null | undefined)?.exitCode;
    const failed = isError || (typeof exitCode === "number" && exitCode !== 0);
    return ends({ content, cap }, failed, (full, lines) =>
      read
        ? `[Shortened: this is the start and the end of the ${count(lines, "line")} asked for, ${count(full.length, "character")}. Read a smaller range with offset and limit.]`
        : `[Output shortened: this is its start and its end; it has ${count(full.length, "character")} in ${count(lines, "line")}. ` +
          `The whole output is in ${stored.path}: search it with grep, or read it.]`,
    );
  },
};

/** A file of more lines than this, read with no range, is shown as an outline, whatever its size. */
export const OUTLINE_OVER_LINES = 2_000;

/** Characters of one declaration line an outline shows. */
const OUTLINE_LINE_CHARS = 160;

const MARKDOWN = /\.(md|mdx|markdown)$/i;
const HEADING = /^#{1,6}\s+\S/;

/**
 * Lines that open a declaration, by the words languages use for it. A pattern
 * list, not a parser: it is the same for every language, and it will miss
 * some and list a few that are not. Semantic outlines are milestone eleven.
 */
const DECLARATIONS = [
  /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|enum|namespace)\s+[\w$]/,
  /^(?:export\s+)?(?:declare\s+)?type\s+[\w$]+\s*[=<]/,
  /^export\s+(?:const|let|var|default|\{|\*)/,
  /^\s*(?:async\s+)?def\s+\w/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|trait|mod)\s+\w/,
  /^\s*impl\b/,
  /^func\s/,
  // A method one level in, which has no keyword of its own in TypeScript or JavaScript: `name(...) {`.
  /^(?:  |\t)(?:(?:private|public|protected|static|async|override|readonly|get|set)\s+)*(?!(?:if|for|while|switch|catch|return|function)\b)[\w$#]+\s*(?:<[^>]*>)?\((?:.*[{(])?\s*$/,
];

/** The lines of `text` that open a declaration, each with its 1-based number. Pure; exported for its tests. */
export function outlineOf(text: string, path: string): { line: number; text: string }[] {
  const patterns = MARKDOWN.test(path) ? [HEADING] : DECLARATIONS;
  const found: { line: number; text: string }[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.replace(/\r$/, "");
    if (!patterns.some((pattern) => pattern.test(line))) continue;
    const shown = line.trimEnd();
    found.push({ line: index + 1, text: shown.length <= OUTLINE_LINE_CHARS ? shown : `${shown.slice(0, OUTLINE_LINE_CHARS)}...` });
  }
  return found;
}

/**
 * A large file read with no range, as an outline: the lines that open a
 * declaration, with their numbers, so the model reads the range it needs
 * instead of the whole file (milestone seven, ticket 06). Large is over the
 * cap, or over `OUTLINE_OVER_LINES` lines. A file with no such line (a log,
 * data) is shown by its start and its end. The outline keeps within the cap;
 * what does not fit is counted.
 *
 * Only in a session whose `read` takes a range: the rule is in new sessions'
 * rules, and a continued session keeps the ones it recorded (ADR-0006).
 */
export const outlineRule: PreviewRule = {
  name: "outline",
  show({ content, isError, toolName, args, cap }) {
    if (toolName !== "read" || isError || ranged(args)) return undefined;
    const full = textOf(content);
    const totalLines = full.split("\n").length - (full.endsWith("\n") ? 1 : 0);
    if (full.length <= cap && totalLines <= OUTLINE_OVER_LINES) return undefined;
    const path = String((args as { path?: unknown } | null | undefined)?.path ?? "the file");
    const size = `${count(totalLines, "line")}, ${count(full.length, "character")}`;
    const how = "Read a range with offset and limit, or search the file with grep.";
    const found = outlineOf(full, path);
    if (found.length === 0) {
      const shown = ends({ content, cap }, false, () => `[Too long to return whole: ${path} has ${size}. This is its start and its end. ${how}]`);
      return { ...shown, reason: `a whole file of ${size}, with no declarations to outline` };
    }
    const top = `[Outline: ${path} has ${size}, too long to return whole. These lines open a declaration, each after its line number.]`;
    const kept: string[] = [];
    let used = 0;
    for (const { line, text } of found) {
      const entry = `${line}\t${text}`;
      if (used + entry.length + 1 > cap) break;
      kept.push(entry);
      used += entry.length + 1;
    }
    const more = found.length - kept.length;
    const bottom = `[${more > 0 ? `${count(more, "more declaration")} not listed. ` : ""}${how}]`;
    const others = content.filter((block) => block.type !== "text");
    return {
      content: [{ type: "text", text: [top, ...kept, bottom].join("\n") }, ...others],
      reason: `a whole file of ${size}`,
      details: { cut: { totalChars: full.length, keptChars: used }, outline: { declarations: found.length, listed: kept.length } },
    };
  },
};

const lineCount = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : undefined);

/**
 * The lines of a shell command's output its call asked for with `head` and
 * `tail` (milestone seven, ticket 04). The model names the slice it needs
 * before the command runs, and the rest never enters the context; the command
 * itself runs and reports in full, so the developer and the store have all of
 * it. The first line, the exit code, is always kept. A slice that is itself
 * over the cap is left to the next rule.
 */
export const sliceRule: PreviewRule = {
  name: "slice",
  show({ content, toolName, args, cap, stored }) {
    if (toolName !== "shell") return undefined;
    const asked = (args ?? {}) as { head?: unknown; tail?: unknown };
    const head = lineCount(asked.head);
    const tail = lineCount(asked.tail);
    if (head === undefined && tail === undefined) return undefined;
    const full = textOf(content);
    // The report's first line is the exit code (src/tools/shell.ts); the slice is of what follows.
    const firstEnd = full.indexOf("\n");
    const first = firstEnd === -1 ? full : full.slice(0, firstEnd + 1);
    const body = (firstEnd === -1 ? "" : full.slice(firstEnd + 1)).replace(/^\n/, "");
    const lines = body.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (lines.length <= (head ?? 0) + (tail ?? 0)) return undefined;
    const start = head ? lines.slice(0, head) : [];
    const end = tail ? lines.slice(lines.length - tail) : [];
    const left = lines.length - start.length - end.length;
    const which = [head ? `the first ${count(start.length, "line")}` : "", tail ? `the last ${count(end.length, "line")}` : ""].filter(Boolean).join(" and ");
    const text =
      first +
      (start.length ? `\n${start.join("\n")}\n` : "") +
      (start.length && end.length ? `[... ${count(left, "line")} not shown ...]\n` : end.length ? "\n" : "") +
      (end.length ? `${end.join("\n")}\n` : "") +
      `\n[As asked, ${which} of ${count(lines.length, "line")}; ${count(left, "line")} not shown. The whole output is in ${stored.path}: search it with grep, or read it.]`;
    if (text.length > cap) return undefined;
    const others = content.filter((block) => block.type !== "text");
    return {
      content: [{ type: "text", text }, ...others],
      reason: `the call asked for ${[head ? `head ${head}` : "", tail ? `tail ${tail}` : ""].filter(Boolean).join(" and ")}`,
      details: { cut: { totalChars: full.length, keptChars: first.length + start.join("\n").length + end.join("\n").length } },
    };
  },
};

/** Maximum uses tighter limits only for unbounded reads and searches. */
const adaptive: PreviewRule = {
  name: "adaptive",
  show(input) {
    if (input.isError || input.content.some(b => b.type !== "text")) return undefined;
    const via = input.toolName === "use_tool" ? input.args as { name?: string; arguments?: unknown } : undefined;
    const toolName = via?.name ?? input.toolName;
    const args = via ? via.arguments : input.args;
    if (ranged(args)) return undefined;
    const budget = toolName === "read" ? 16000 : ["grep", "find", "ls"].includes(toolName) ? 6000 : undefined;
    if (!budget || budget >= input.cap) return undefined;
    const full = textOf(input.content);
    if (full.length < budget * 1.5) return undefined;
    const call = { ...input, args, toolName, cap: budget };
    return toolName === "read" ? outlineRule.show(call) : previewRule.show(call);
  },
};

export const PREVIEW_RULES: Record<string, PreviewRule> = {
  [evidenceRule.name]: evidenceRule,
  [adaptive.name]: adaptive,
  [capRule.name]: capRule,
  [previewRule.name]: previewRule,
  [sliceRule.name]: sliceRule,
  [outlineRule.name]: outlineRule,
  ...SUMMARISERS,
};

/**
 * The rules a new session starts with, in the order they are asked. Between
 * them they answer for every text over the cap: `outline` for a whole file,
 * `preview` for the rest. A record from before there were any ran `cap`.
 */
export const DEFAULT_PREVIEW_RULES = ["slice", "outline", "preview"];

/**
 * The text of a result's text blocks, run together as the store keeps it. With
 * no separator, a rule over this one text shows the model the same characters
 * as over the blocks it came from, so a replay from the store reproduces them.
 */
export function textOf(content: Content): string {
  return content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

/** The rules' choice for one result: what the model sees, the details the rule adds, and the record of it. */
export type Choice = { content: Content; details: Record<string, unknown>; shown: ShownRecord };

/**
 * Ask the rules, in order, what the model sees of a result whose full text is
 * already stored; the first that answers decides, and none answering means the
 * whole result. Pure: the runner and a replay reach the same choice.
 */
export function choose(called: PreviewInput, rules: readonly string[]): Choice {
  // A `file` call (milestone 7B) is shown as the tool its op names: a whole-file read gets `outline`, as `read`'s does.
  const acting = asOp(called.toolName, called.args);
  const input: PreviewInput = { ...called, toolName: acting.name, args: acting.args };
  const { stored } = input;
  for (const name of rules) {
    const rule = PREVIEW_RULES[name];
    if (!rule) throw new Error(`no preview rule "${name}"`);
    let shown = rule.show(input);
    if (!shown) continue;
    // Keep the selected range and recovery notice. Only change its representation.
    if ((name === "slice" || name === "shell-preview" || name === "preview") && rules.includes("evidence")
      && input.toolName === "shell" && !input.isError && (input.details as { exitCode?: number })?.exitCode === 0
      && shown.content.length === 1 && shown.content[0]?.type === "text"
      && stored.chars <= 2_000_000 && !textOf(input.content).includes("[stderr]")) {
      const original = shown.content[0].text;
      const text = packCounters(original);
      if (text !== original) shown = { ...shown, content: [{ type: "text", text }], reason: shown.reason + "; consecutive counters grouped" };
    }
    return { content: shown.content, details: shown.details ?? {}, shown: { rule: name, reason: shown.reason, sha256: stored.sha256, chars: stored.chars, path: stored.path } };
  }
  return { content: input.content, details: {}, shown: { rule: "whole", reason: "within every rule's limits", sha256: stored.sha256, chars: stored.chars, path: stored.path } };
}

/**
 * Store a result's full text and let the session's rules choose what the model
 * sees. Returns the result to record, `details.shown` added. A result with no
 * text (an image) is left as it is.
 */
export function preview(
  result: { content: Content; details: unknown; isError: boolean },
  context: { toolName: string; args: unknown; cap: number; rules: readonly string[]; store: OutputStore },
): { content: Content; details: unknown } {
  if (!result.content.some((block) => block.type === "text")) return { content: result.content, details: result.details };
  const stored = context.store.put(textOf(result.content));
  const input: PreviewInput = { content: result.content, isError: result.isError, details: result.details, toolName: context.toolName, args: context.args, cap: context.cap, stored };
  const choice = choose(input, context.rules);
  const base = typeof result.details === "object" && result.details !== null ? result.details : {};
  return { content: choice.content, details: { ...base, ...choice.details, shown: choice.shown } };
}
