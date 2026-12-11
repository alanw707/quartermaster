import { patiently, replaceFile, withFileLock } from "./file-update.ts";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { jsonFault } from "./json-position.ts";
import { qmHome } from "./paths.ts";
import type { RuleBook } from "./permissions.ts";
import { ConfigError, PROJECT_FOLDER, projectFileName } from "./settings.ts";

/**
 * "Always allow" rules (spec stories 20–21). A rule lets a call through
 * without asking:
 *
 *   - `{ tool }`: every call of that tool;
 *   - `{ tool: "shell", prefix }`: a command that starts with `prefix` at a
 *     word boundary, so `bun test` matches `bun test x` but not `bun testing`.
 *
 * Rules live in two files, both always applied (every folder is trusted):
 *
 *   - the user's, `<Quartermaster home>/permissions.json`, everywhere;
 *   - the project's, `<session folder>/.quartermaster/permissions.json`,
 *     where "always" at a prompt saves the rule it makes.
 *
 * A file is `{ "rules": [ { "tool": "shell", "prefix": "bun test" }, ... ] }`.
 * Other top-level keys are kept when the file is written, and ignored.
 *
 * A shell command is matched part by part: chained with `;`, `&&`, `||`,
 * `|`, `&` or a line break, it matches only when every part matches a rule.
 * A command that can run something no prefix shows (a subexpression `$(...)`
 * or `(...)`, a backtick, which is also PowerShell's line continuation, or a
 * redirection `<` / `>` that can write a file) never matches a prefix rule,
 * and is asked about.
 */

export type PermissionRule = { tool: string; prefix?: string };
export type RuleSource = "user" | "project";
/** A rule with the file it came from. */
export type SourcedRule = { rule: PermissionRule; source: RuleSource; file: string };

/** The user's rule file: `<Quartermaster home>/permissions.json`. */
export function userRulesPath(): string {
  return join(qmHome(), "permissions.json");
}

/** A project's rule file: `<folder>/.quartermaster/permissions.json`. */
export function projectRulesPath(cwd: string): string {
  return join(cwd, PROJECT_FOLDER, "permissions.json");
}

/** How the project rule file is listed in `session_start.projectFiles`. */
export const PROJECT_RULES_FILE = projectFileName("permissions.json");

// ------------------------------------------------------------ shell commands

/** `2>&1` merges two output streams and writes nothing; it is left out before a command is checked. */
const MERGE_STREAMS = /(^|\s)2>&1(?=\s|$)/g;
/** Characters that let a command run or write something its words do not show. */
const HIDDEN_EFFECTS = /[`()<>]|\$\{|\$\(/;
/** What chains one command to the next. */
const SEPARATORS = /\r\n|\r|\n|;|&&|\|\||\||&/;

const words = (text: string) => text.trim().split(/\s+/).filter((word) => word.length > 0);

/**
 * The parts of a chained command, each with its whitespace collapsed, or
 * undefined when the command can do something no prefix shows (see above).
 * Separators inside quotes split too: a quoted `;` can only make more parts,
 * each of which must match, so this asks more, never less.
 */
export function commandParts(command: string): string[] | undefined {
  const text = command.replace(MERGE_STREAMS, "$1");
  if (HIDDEN_EFFECTS.test(text)) return undefined;
  return text
    .split(SEPARATORS)
    .map((part) => words(part).join(" "))
    .filter((part) => part.length > 0);
}

/** Whether one part of a command starts with `prefix` at a word boundary. Case and words count exactly. */
export function prefixMatches(prefix: string, part: string): boolean {
  const want = words(prefix).join(" ");
  const have = words(part).join(" ");
  return want.length > 0 && (have === want || have.startsWith(want + " "));
}

/** What "always" proposes for a command: its first word, and the second too when that is not an option or a path. */
export function proposePrefix(command: string): string {
  const first = (commandParts(command) ?? command.split(SEPARATORS).map((part) => words(part).join(" ")).filter(Boolean))[0] ?? "";
  const [one, two] = words(first);
  if (one === undefined) return "";
  return two !== undefined && /^[A-Za-z][\w:.-]*$/.test(two) && !/[\\/.]/.test(two) ? `${one} ${two}` : one;
}

/**
 * Says what is wrong with a rule, or undefined when it can be saved and
 * matched: a tool name, and a prefix only for `shell`, with no separator or
 * character a matched command may not hold.
 */
export function ruleProblem(rule: unknown): string | undefined {
  if (typeof rule !== "object" || rule === null || Array.isArray(rule)) return "is not an object like { \"tool\": \"write\" }";
  const { tool, prefix } = rule as Record<string, unknown>;
  if (typeof tool !== "string" || tool.trim().length === 0) return "has no \"tool\"";
  if (prefix === undefined) return undefined;
  if (tool !== "shell") return "has a \"prefix\", which only a shell rule may have";
  if (typeof prefix !== "string" || words(prefix).length === 0) return "has a \"prefix\" that is not a command's first words";
  const parts = commandParts(prefix);
  if (parts === undefined || parts.length !== 1) return `has a prefix "${prefix}" that chains commands or holds ( ) < > \` or $( )`;
  return undefined;
}

/** A rule as saved: the tool, and for a shell rule its prefix with whitespace collapsed. */
function normalize(rule: PermissionRule): PermissionRule {
  return rule.prefix === undefined ? { tool: rule.tool } : { tool: rule.tool, prefix: words(rule.prefix).join(" ") };
}

const sameRule = (a: PermissionRule, b: PermissionRule) => a.tool === b.tool && (a.prefix ?? null) === (b.prefix ?? null);

// -------------------------------------------------------------------- files

type Json = Record<string, unknown>;

function readJson(file: string): Json | undefined {
  if (!existsSync(file)) return undefined;
  const text = patiently(() => readFileSync(file, "utf8")).replace(/^﻿/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const fault = jsonFault(text);
    const where = fault ? ` at line ${fault.line}, column ${fault.column}: ${fault.reason}` : `: ${(error as Error).message}`;
    throw new ConfigError(file, `is not valid JSON${where}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ConfigError(file, 'is not a JSON object like { "rules": [] }');
  const rules = (parsed as Json).rules;
  if (rules !== undefined) {
    if (!Array.isArray(rules)) throw new ConfigError(file, 'has a "rules" that is not a list');
    rules.forEach((rule, index) => {
      const problem = ruleProblem(rule);
      if (problem) throw new ConfigError(file, `has a rule (number ${index + 1}) that ${problem}`);
    });
  }
  return parsed as Json;
}

/**
 * The rules in one file, in order; none when it does not exist. Throws a
 * `ConfigError` naming the file when it cannot be used.
 */
export function readRuleFile(file: string): PermissionRule[] {
  const rules = (readJson(file)?.rules ?? []) as PermissionRule[];
  return rules.map(normalize);
}

function writeRules(file: string, json: Json, rules: PermissionRule[]): void {
  replaceFile(file, JSON.stringify({ ...json, rules }, null, 2) + "\n");
}

/**
 * Add a rule to a file, making the file (and its folder) when needed. A rule
 * the file already has is not added twice. Returns the rule as saved. Throws
 * a `ConfigError` for a file that cannot be used (it is left as it is) and an
 * `Error` for a rule that cannot be saved.
 */
export function addRule(file: string, rule: PermissionRule): PermissionRule {
  const problem = ruleProblem(rule);
  if (problem) throw new Error(`the rule ${JSON.stringify(rule)} ${problem}`);
  return withFileLock(file, () => {
    const json = readJson(file) ?? {};
    const rules = ((json.rules ?? []) as PermissionRule[]).map(normalize);
    const saved = normalize(rule);
    if (!rules.some((have) => sameRule(have, saved))) writeRules(file, json, [...rules, saved]);
    return saved;
  });
}

/** Remove a rule (every copy of it) from a file. Returns whether the file had it. */
export function removeRule(file: string, rule: PermissionRule): boolean {
  return withFileLock(file, () => {
    const json = readJson(file);
    if (!json) return false;
    const target = normalize(rule);
    const rules = ((json.rules ?? []) as PermissionRule[]).map(normalize);
    const kept = rules.filter((have) => !sameRule(have, target));
    if (kept.length === rules.length) return false;
    writeRules(file, json, kept);
    return true;
  });
}

export type LoadedRules = {
  /** Every rule in effect, the user's first. */
  rules: SourcedRule[];
  /** Each layer's file, whether or not it exists. `project` is undefined without a folder. */
  files: { user: string; project?: string };
  /** `[".quartermaster/permissions.json"]` when the folder has that file, as `session_start.projectFiles` lists it. */
  projectFiles: string[];
};

/**
 * The rules for a session in `cwd` (without it, the user's only). Reads the
 * files afresh on every call, so a rule added or removed applies at the next
 * call. Throws a `ConfigError` naming the file when one cannot be used.
 */
export function loadRules(cwd?: string): LoadedRules {
  const user = userRulesPath();
  const project = cwd === undefined ? undefined : projectRulesPath(cwd);
  const rules: SourcedRule[] = readRuleFile(user).map((rule) => ({ rule, source: "user" as const, file: user }));
  const projectFiles: string[] = [];
  // In the folder that holds the Quartermaster home, the project file is the user's: it counts once.
  if (project !== undefined && resolve(project).toLowerCase() !== resolve(user).toLowerCase()) {
    if (existsSync(project)) projectFiles.push(PROJECT_RULES_FILE);
    rules.push(...readRuleFile(project).map((rule) => ({ rule, source: "project" as const, file: project })));
  }
  return { rules, files: { user, ...(project !== undefined ? { project } : {}) }, projectFiles };
}

/**
 * The rules that let this call through, or undefined when it must be asked
 * about. A tool rule covers every call of its tool. A shell command needs a
 * rule for each of its parts: the first rule that matches each part is
 * listed, once.
 */
export function matchRules(rules: readonly SourcedRule[], toolName: string, args: unknown): SourcedRule[] | undefined {
  const whole = rules.find(({ rule }) => rule.tool === toolName && rule.prefix === undefined);
  if (whole) return [whole];
  if (toolName !== "shell") return undefined;
  const command = (args as { command?: unknown } | undefined)?.command;
  if (typeof command !== "string") return undefined;
  const parts = commandParts(command);
  if (parts === undefined || parts.length === 0) return undefined;
  const used: SourcedRule[] = [];
  for (const part of parts) {
    const match = rules.find(({ rule }) => rule.tool === "shell" && rule.prefix !== undefined && prefixMatches(rule.prefix, part));
    if (!match) return undefined;
    if (!used.includes(match)) used.push(match);
  }
  return used;
}
/**
 * Build the rule book a session's permission check uses: the user's and the
 * project's rules for `cwd`, read afresh at every call, and "always" saving
 * to the project's file. A rule file that has become unusable mid-session
 * lets nothing through: the call is asked about.
 */
export function ruleBook(cwd: string): RuleBook {
  return {
    match(toolName, args) {
      let rules: SourcedRule[];
      try {
        rules = loadRules(cwd).rules;
      } catch (error) {
        if (error instanceof ConfigError) return undefined;
        throw error;
      }
      return matchRules(rules, toolName, args);
    },
    save(rule) {
      const { files } = loadRulesFiles(cwd);
      const file = files.project ?? files.user;
      return { rule: addRule(file, rule), source: file === files.user ? "user" : "project", file };
    },
    propose: proposePrefix,
    prefixProblem: (prefix) => ruleProblem({ tool: "shell", prefix }),
  };
}

/** The files `loadRules` reads, without reading them; the project's is undefined when it is the user's. */
function loadRulesFiles(cwd: string): { files: { user: string; project?: string } } {
  const user = userRulesPath();
  const project = projectRulesPath(cwd);
  return { files: { user, ...(resolve(project).toLowerCase() !== resolve(user).toLowerCase() ? { project } : {}) } };
}
