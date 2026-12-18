import { relative, resolve, sep } from "node:path";
import type { PermissionRule, SourcedRule } from "./permission-rules.ts";
import type { ReadAnswer } from "./session-phase.ts";
import { realOrNearest } from "./tools/context.ts";
import { asOp } from "./tools/file-op.ts";
import { DEFAULT_SHELL_TIMEOUT, MAX_SHELL_TIMEOUT } from "./tools/shell-limits.ts";

/**
 * Permission levels. A level is chosen when the session starts and holds for
 * the whole session. "ask" asks before every write, edit and command;
 * "allow-edits" lets writes and edits through and still asks for commands;
 * "yolo" lets everything through, and `qm run` says so at start.
 */
export const PERMISSION_LEVELS = ["ask", "allow-edits", "yolo"] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];
export const DEFAULT_PERMISSION_LEVEL: PermissionLevel = "ask";

export function isPermissionLevel(name: string): name is PermissionLevel {
  return (PERMISSION_LEVELS as readonly string[]).includes(name);
}

/**
 * How a call was decided, as written to the session record's `permission`
 * event and sent as `permission_decided`.
 */
export type PermissionDecision = {
  decision: "allowed" | "denied";
  /**
   * Who decided. "user": the developer answered. "level": the session's level
   * allowed it. "rule": an "always allow" rule. "read_only": the tool changes
   * nothing. "end_of_input": there was no one to ask. "interrupt": Ctrl+C
   * while the prompt waited.
   */
  by: "user" | "level" | "rule" | "read_only" | "end_of_input" | "interrupt";
  /**
   * How it was made (spec story 23). "asked": the developer was asked (and
   * answered, or did not). "rule": `rules` let it through. "yolo": the yolo
   * level. "level": the allow-edits level let an edit or write through.
   * "read_only": a tool that changes nothing.
   */
  how: "asked" | "rule" | "yolo" | "level" | "read_only";
  /** With `how: "rule"`: the rules that let it through, each with its file. A chained command lists one per rule used. */
  rules?: RuleUse[];
  /** With an "always" answer: the rule it saved, and where. */
  saved?: RuleUse;
  /** With an "always" answer whose rule could not be saved: why. The call is still allowed. */
  notSaved?: string;
};

/** A rule as a decision records it: the rule, the file it is in, and whether that file is the user's or the project's. */
export type RuleUse = PermissionRule & { source: SourcedRule["source"]; file: string };

/**
 * Which calls change nothing: they are always allowed, and recorded as `read_only`. Each tool declares it
 * (`readOnly` on the tool, tools/context.ts): the read and search built-ins, `tool_search` (it only reads the
 * lookup's catalogue), `delegate` (it only starts workers, whose own calls are each decided, ADR-0023), the code
 * lookups, a `file` read, a browser snapshot. An extension tool registered `readOnly` is in a set of names.
 * `use_tool` is decided as the tool it calls (runner.ts `checkPermission`).
 */
export type ReadOnlyCheck = ReadonlySet<string> | ((toolName: string, args: unknown) => boolean);

const isReadOnly = (readOnly: ReadOnlyCheck | undefined, toolName: string, args: unknown) =>
  readOnly === undefined ? false : typeof readOnly === "function" ? readOnly(toolName, args) : readOnly.has(toolName);
/** Tools the "allow-edits" level lets through. `rename` (milestone eleven) is a write across files, decided as an edit. */
const EDITS = new Set(["write", "edit", "rename"]);

/**
 * The "always allow" rules a check consults and adds to (`ruleBook` in
 * permission-rules.ts makes the session's).
 */
export type RuleBook = {
  /** The rules that let this call through, or undefined when it must be asked about. */
  match(toolName: string, args: unknown): SourcedRule[] | undefined;
  /** Save a rule made by an "always" answer. Throws when it cannot be saved. */
  save(rule: PermissionRule): SourcedRule;
  /** The prefix "always" proposes for a command. */
  propose(command: string): string;
  /** What is wrong with a prefix typed for a shell rule, or undefined. */
  prefixProblem(prefix: string): string | undefined;
};

export type PermissionCheck = {
  level: PermissionLevel;
  /** Puts the question to the developer: the whole of what will be written or run. */
  ask: (description: string) => void;
  /** Reads the developer's answer; undefined when input has ended or `signal` aborted. Without it every asked call is denied. */
  readAnswer?: ReadAnswer;
  /** The id of the question asked (the call's tool call id), given to `readAnswer` so its answer is routed by id. */
  question?: string;
  /** After "always" on a shell call with no prefix given: asks for the prefix, proposing one. The answer comes through `readAnswer`; empty takes the proposal. */
  askPrefix?: (proposal: string, problem?: string) => void;
  /** The "always allow" rules. Without them, nothing is allowed by rule and "always" is a plain yes. */
  rules?: RuleBook;
  /** The turn's abort signal. An interrupt while the prompt waits denies the call. */
  signal?: AbortSignal;
  /** Which calls run without asking: by the called tool's name and arguments (before a `file` op is resolved). Without it every call is decided by level, rule or prompt. */
  readOnly?: ReadOnlyCheck;
  /** What the prompt shows, in place of `describeCall`: a rename's diff per file, worked out before it is asked about (milestone eleven). */
  description?: string;
  /** The session's folder, which a write's path is resolved against to tell whether it is a protected file. */
  cwd?: string;
  /** Files the call writes besides its `path`: a rename's planned files, each checked like the path. */
  writes?: readonly string[];
};

/**
 * An answer to a permission prompt: `y`/`yes`, `n`/`no` (anything else is
 * no), or `a`/`always`, optionally followed by the prefix for a shell rule,
 * as in `always bun test`. The app's route gives its answer in this form too.
 */
export function parseAnswer(answer: string): { kind: "yes" | "no" } | { kind: "always"; prefix?: string } {
  const text = answer.trim();
  if (/^(y|yes)$/i.test(text)) return { kind: "yes" };
  const always = /^(a|always)(?:\s+([\s\S]*))?$/i.exec(text);
  if (always) return always[2]?.trim() ? { kind: "always", prefix: always[2].trim() } : { kind: "always" };
  return { kind: "no" };
}

const use = ({ rule, source, file }: SourcedRule): RuleUse => ({ ...rule, source, file });

/**
 * Decide one tool call. Every call gets a decision, a read-only one
 * included, so the record says why each call ran. A tool this module does
 * not know is asked about, so a new tool is never allowed by oversight.
 *
 * In order: a read-only tool; the yolo level; the allow-edits level for an
 * edit or write; an "always allow" rule; otherwise the developer is asked.
 *
 * A `file` call (milestone 7B, ticket 05) is decided exactly as the tool its op names, with that tool's
 * arguments: a read needs no permission; a write or an edit is asked about, let through by allow-edits,
 * and matched against and saved as a `write` or `edit` rule.
 */
export async function decide(check: PermissionCheck, calledName: string, calledArgs: unknown): Promise<PermissionDecision> {
  const { name: toolName, args } = asOp(calledName, calledArgs);
  const unasked = decideWithoutAsking(check, toolName, args);
  if (unasked) return unasked;

  check.ask(check.description ?? describeCall(toolName, args));
  const read = async () => {
    const answer = await check.readAnswer?.(check.signal, check.question);
    if (check.signal?.aborted) return { denied: { decision: "denied", by: "interrupt", how: "asked" } as PermissionDecision };
    if (answer === undefined) return { denied: { decision: "denied", by: "end_of_input", how: "asked" } as PermissionDecision };
    return { answer };
  };
  const first = await read();
  if (first.denied) return first.denied;
  const answer = parseAnswer(first.answer!);
  if (answer.kind !== "always") return { decision: answer.kind === "yes" ? "allowed" : "denied", by: "user", how: "asked" };
  const allowed: PermissionDecision = { decision: "allowed", by: "user", how: "asked" };
  if (!check.rules) return allowed;

  let rule: PermissionRule = { tool: toolName };
  if (toolName === "shell") {
    const command = String((args as { command?: unknown } | undefined)?.command ?? "");
    const proposal = check.rules.propose(command);
    // Without a way to ask, the proposal is taken, and a bad prefix saves nothing (the call is still allowed).
    let prefix = answer.prefix ?? (check.askPrefix ? undefined : proposal);
    let problem = prefix === undefined ? undefined : check.rules.prefixProblem(prefix);
    while (check.askPrefix && (prefix === undefined || problem !== undefined)) {
      check.askPrefix(proposal, problem);
      const next = await read();
      if (next.denied) return next.denied;
      prefix = next.answer!.trim() || proposal;
      problem = check.rules.prefixProblem(prefix);
    }
    if (problem !== undefined) return { ...allowed, notSaved: `the prefix "${prefix}" ${problem}` };
    rule = { tool: "shell", prefix };
  }
  try {
    return { ...allowed, saved: use(check.rules.save(rule)) };
  } catch (error) {
    return { ...allowed, notSaved: (error as Error).message };
  }
}

/**
 * The decision `decide` makes without asking anyone (a read-only tool, the level, a rule), or undefined when
 * it would ask. A Worker's calls (milestone ten, ticket 03) queue for their chief's one prompt only when they ask.
 */
export function decideWithoutAsking(check: Pick<PermissionCheck, "level" | "rules" | "readOnly" | "cwd" | "writes">, calledName: string, calledArgs: unknown): PermissionDecision | undefined {
  if (isReadOnly(check.readOnly, calledName, calledArgs)) return { decision: "allowed", by: "read_only", how: "read_only" };
  const { name: toolName, args } = asOp(calledName, calledArgs);
  if (isReadOnly(check.readOnly, toolName, args)) return { decision: "allowed", by: "read_only", how: "read_only" };
  if (check.level === "yolo") return { decision: "allowed", by: "level", how: "yolo" };
  // Neither the level nor a rule lets a write through to a file that grants permissions or runs code.
  const paths = [(args as { path?: unknown } | undefined)?.path, ...(check.writes ?? [])];
  if (EDITS.has(toolName) && paths.some((path) => isProtected(check.cwd, path))) return undefined;
  if (check.level === "allow-edits" && EDITS.has(toolName)) return { decision: "allowed", by: "level", how: "level" };
  const matched = check.rules?.match(toolName, args);
  if (matched) return { decision: "allowed", by: "rule", how: "rule", rules: matched.map(use) };
  return undefined;
}

/**
 * Whether a write to `path` could widen what runs unasked: the project's permission rules, settings (checks are
 * commands), MCP servers and extensions under .quartermaster/, or anything under .git/ (hooks, `core.hooksPath`).
 * Check both names: a protected path can itself be a link, and an ordinary link can point into a protected
 * directory. Compare without case on every platform; on a case-sensitive disk this costs only a prompt.
 */
export function isProtected(cwd: string | undefined, path: unknown): boolean {
  if (typeof path !== "string" || !path) return false;
  const folder = resolve(cwd ?? process.cwd());
  const full = resolve(folder, path);
  return protectedName(relative(folder, full)) || protectedName(relative(realOrNearest(folder), realOrNearest(full)));
}

function protectedName(path: string): boolean {
  const parts = path.toLowerCase().split(sep === "\\" ? /[\\/]/ : "/");
  return parts.some((part, i) => part === ".git" || (part === ".quartermaster" && PROTECTED_PROJECT_FILES.has(parts[i + 1] ?? "")));
}

const PROTECTED_PROJECT_FILES = new Set(["permissions.json", "config.json", "mcp.json", "extensions"]);

/** The result text the model gets for a denied call. */
export function deniedReason(toolName: string): string {
  return `The ${toolName} call was denied by user. It did not run and nothing was changed. Do not repeat it unchanged; try another way or ask the user what they want.`;
}

const indent = (text: string) => text.split("\n").map((line) => `  | ${line}`).join("\n");

/**
 * ", which may run for up to 10 minutes" for a command the model gave more time than the default:
 * what allowing it can cost is said before it is allowed. Nothing for the default or less.
 */
function longRun(timeout: unknown): string {
  if (typeof timeout !== "number" || !(timeout > DEFAULT_SHELL_TIMEOUT)) return "";
  const seconds = Math.min(timeout, MAX_SHELL_TIMEOUT);
  const minutes = Math.round(seconds / 60);
  return `, which may run for up to ${seconds % 60 === 0 || seconds >= 600 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${seconds} seconds`}`;
}

/** What the developer is shown before answering: the whole of what will be written or run. */
export function describeCall(calledName: string, calledArgs: unknown): string {
  const { name: toolName, args } = asOp(calledName, calledArgs);
  const a = (args ?? {}) as Record<string, unknown>;
  if (toolName === "write") {
    return `Permission needed to write ${a.path} (${String(a.content).length} characters):\n${indent(String(a.content))}`;
  }
  if (toolName === "edit") {
    return `Permission needed to edit ${a.path}, replacing:\n${indent(String(a.oldText))}\nwith:\n${indent(String(a.newText))}`;
  }
  if (toolName === "shell") {
    return `Permission needed to run a command${longRun(a.timeout)}:\n${indent(String(a.command))}`;
  }
  return `Permission needed to call ${toolName}:\n${indent(JSON.stringify(args, null, 2))}`;
}
