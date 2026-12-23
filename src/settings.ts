import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { DEFAULT_CONTEXT_CAP, DEFAULT_HANDOFF_SETTINGS, type HandoffSettings } from "./handoff-settings.ts";
import { DEFAULT_MASKING_SETTINGS, type MaskingSettings } from "./context/masking.ts";
import { DEFAULT_HISTORY_SETTINGS, type HistorySettings } from "./context/summary.ts";
import { AVAILABLE_SUMMARISERS, SUMMARISER_NAMES, evidenceRule } from "./context/summarisers.ts";
import { isProvider, PROVIDERS, type ProviderName } from "./providers.ts";
import { jsonFault } from "./json-position.ts";
import { qmHome } from "./paths.ts";
import { DEFAULT_PERMISSION_LEVEL, isPermissionLevel, PERMISSION_LEVELS, type PermissionLevel } from "./permissions.ts";
import { DEFAULT_WARNINGS, type WarningSettings } from "./warnings.ts";
import { autoProblem, DEFAULT_MODELS, fallbacksProblem, pinProblem, rolesProblem, type ModelsSettings } from "./model-roles.ts";
import { budgetProblem, type Budget, type BudgetSettings } from "./budgets.ts";
import { originListProblem } from "./browser/origins.ts";
import { checkListProblem, DEFAULT_CHECK_SETTINGS, filledCheck, mergeChecks, type CheckConfig, type CheckSettings } from "./checks/config.ts";
import { APPEARANCE_SCHEMA, DEFAULT_APPEARANCE, type Appearance } from "./appearance.ts";
import { ZOOMS } from "./zoom.ts";

/**
 * The settings, layered (spec: Config). Three layers, the later winning, key
 * by key:
 *
 *   1. `default`: the built-in defaults below;
 *   2. `user`: `<Quartermaster home>/config.json`;
 *   3. `project`: `<session folder>/.quartermaster/config.json`.
 *
 * Nested objects merge, so a project can set `handoff.autoContinue` and keep
 * the user's `handoff.contextShare`. A value that is not an object (a number,
 * a string, an array, or one of the maps below) replaces the one before it
 * whole. This is the only reader of `config.json`.
 *
 * Project files are read without a folder prompt and recorded in
 * `session_start.projectFiles`. See projectSettingProblem for limits.
 */

export type ShellName = "powershell" | "bash";
export const SHELLS: readonly ShellName[] = ["powershell", "bash"];

/** The built-in tools a setting can turn off. */
export const TOOL_NAMES = ["read", "write", "edit", "shell", "grep", "find", "ls"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
/** The tool interfaces `tools.interface` chooses between (milestone 7B, ticket 05). */
export const TOOL_INTERFACES = ["default", "short", "file", "compact"] as const;
export type ToolInterface = (typeof TOOL_INTERFACES)[number];

export type Settings = {
  /** User preference for the next desktop launch. */
  desktop: { graphics: "smooth" | "system"; autoCollapseOutput: boolean; suggestions: boolean; zoom: number; appearance: Appearance };
  /** The provider `qm run` uses when `--provider` is left out; null for none. */
  provider: ProviderName | null;
  /** The model `qm run` uses when `--model` is left out; null for none. */
  model: string | null;
  /**
   * How hard a model that can reason thinks before it replies, and asks for a readable summary of it
   * (ADR-0017); `off` asks for none. A model that cannot reason is sent nothing either way.
   */
  thinking: ThinkingSetting;
  /** Allow one step more reasoning on the turn receiving a new required failure. */
  adaptiveThinking: boolean;
  /** Commands can write only in the project (ADR-0035). Windows, with PowerShell. */
  sandbox: boolean;
  /** The permission level a session starts with when none is chosen. */
  permissionLevel: PermissionLevel;
  /** The folder a session works in when no project is chosen, a full path; null for `Quartermaster` in Documents (project-home.ts). */
  projectFolder: string | null;
  /** The shell the shell tool runs commands in. */
  shell: ShellName;
  /**
   * Each built-in tool, on (true) or off (false); and which tools are sent in full (ADR-0014).
   * `core`: tools sent in full rather than behind the lookup (an extension tool is behind it otherwise).
   * `lookup`: built-in tools put behind the lookup. Each list replaces the one before it whole.
   * `result_search`: send the `result_search` tool (milestone 7B); off by default. Not one of `TOOL_NAMES`,
   * so the default tool set is unchanged until the tool earns its place on measured evidence.
   * `web_search`: send the `web_search` tool (ADR-0031), where the session's provider can search; on by default.
   * `interface`: the tool interface a new session gets (milestone 7B, ticket 05): `default`, today's tools; `short`,
   * the same tools with shortened descriptions; `file`, one `file` tool in place of read, write and edit. A continued
   * session keeps the definitions it recorded (ADR-0006).
   */
  tools: Record<ToolName, boolean> & { result_search: boolean; web_search: boolean; interface: ToolInterface; core: string[]; lookup: string[] };
  /** The search tools (`grep`, `find`, `ls`). `gitignore`: skip what `.gitignore` files ignore. `.git/` is skipped either way. */
  search: { gitignore: boolean };
  warnings: WarningSettings;
  /**
   * The share of the model's context limit, above 0 and at most 1, that the context shares are measured
   * against: `handoff.contextShare`, `warnings.contextShare` and `masking.contextShare`. 1 for the whole limit.
   */
  contextCap: number;
  contextPolicy: "full" | "balanced" | "maximum";
  handoff: HandoffSettings;
  /**
   * Masking old tool outputs (ADR-0020). `on`: new sessions mask. `contextShare`: the share of the context
   * limit past which a batch is judged; null for three quarters of `handoff.contextShare` (0.6 with handoffs
   * off). `keep`: the newest tool results never masked.
   */
  masking: MaskingSettings;
  /**
   * History summaries, an experiment (milestone 7B, ADR-0028). `summarise`: new sessions send the older
   * messages as one summary past `contextShare` (null: as `masking.contextShare`'s null). `keep`: the
   * newest messages never summarised. Off by default.
   */
  history: HistorySettings;
  /**
   * Summarisers (milestone 7B): preview rules that show the model a command's evidence instead of its
   * log, by name (`bun-test`, `tsc`, `git-status`, `install`, `collapse`, `shell-preview`). New sessions ask them in the
   * order named, after `slice` and before `outline` and `preview`; none by default. Replaced whole.
   */
  summarisers: string[];
  /** Memory (ADR-0015). `recall`: append a Memory Recall note before each developer message; `recallCount`: the most memories one note names. */
  memory: { recall: boolean; recallCount: number; integrity: boolean };
  /** Extensions (ADR-0013). `off`: names of extensions of any layer to leave out. A config's list replaces the one before it whole. */
  extensions: { off: string[] };
  /** Self-update of an npm install. `check`: ask the npm registry for a newer version at launch and every few hours (QM_UPDATE_CHECK=0 turns it off too). */
  updates: { check: boolean };
  /**
   * The session record's format (ADR-0003). `requestDeltas`: write a request's messages as a continuation of the
   * request before (ADR-0030), so a long session's record grows with its messages, not their square. On by default
   * from 0.5.15: every version from 0.5.14 reads both forms, and `false` writes records an older version reads.
   */
  record: { requestDeltas: boolean };
  /**
   * Skills (ticket 06). `off`: names of skills, of any folder, to leave out (ticket 11). Replaced whole, like `extensions.off`.
   * `alwaysOn` (issue #101): names of the user's own skills whose bodies a new session (and a Handoff's) loads into its
   * system prompt, in this order; a project may only narrow the user's list. `catalogue`: how `{{skills}}` advertises the
   * others, `paths` (each `SKILL.md` path) or `names` (name and a short description, read as `skill:<name>`).
   */
  skills: { off: string[]; alwaysOn: string[]; catalogue: "paths" | "names" };
  /** MCP servers (ticket 08). `off`: names of `mcp.json` servers to leave out (ticket 11). Replaced whole. */
  mcp: { off: string[] };
  /**
   * The retrospective (ticket 10). `auto`: `"end"` runs it when a session of `minTurns` or more turns
   * ends by `/end` or by Handoff; `"off"` runs it only on `/retro`. `autoApply`: accept every Improvement
   * Proposal as it is recorded.
   */
  retro: RetroSettings;
  /**
   * The project's checks (milestone nine, ADR-0022; checks/config.ts). `list` is merged by name across the
   * layers, a project's check replacing a user's of the same name; a config file may give the list as `checks` itself.
   */
  checks: CheckSettings;
  /** Acceptance criteria in words: what "done" means in this project, beside the checks. Replaced whole. */
  acceptance: string[];
  /** Chief and workers (milestone ten, ADR-0023). `enabled`: a new session that is not a worker gets the `delegate` tool. */
  workers: { enabled: boolean; maxPerRun: number | null; allowedModels: string[] | null };
  /**
   * The worktrees Quartermaster makes (a writing worker's, a session started to work in one). `setup`: a command
   * run in a new one before its baseline, such as `"bun install --frozen-lockfile"`, decided as a shell call is and
   * recorded as `worktree_setup`; null for none. `setupTimeoutSeconds`: how long it may run.
   */
  worktrees: { setup: string | null; setupTimeoutSeconds: number };
  /**
   * The code tools (milestone eleven, ADR-0025). `enabled`: a new session in a folder that holds TypeScript gets
   * `definition`, `references`, `diagnostics` and `rename`; off, it has text search alone (the evaluation's "without").
   */
  code: { enabled: boolean };
  /**
   * Model routing (milestone twelve, ADR-0026; model-roles.ts). `roles`: role name to "provider/model", replaced whole.
   * `pin`: one "provider/model" for every role and default, or null. `fallbacks`: `{ from, to, on? }` rules taken
   * only on a rate limit or an overload, replaced whole.
   */
  models: ModelsSettings;
  /**
   * Budgets (milestone twelve, ticket 03; budgets.ts): per session, per Session Tree and per day, each
   * `{ amount, unit, notional? }` or null for none. Reaching one pauses new requests across the whole tree.
   */
  budgets: BudgetSettings;
  /**
   * The session's browser (milestone fourteen, ADR-0029). `origins`: the origins it may open, such as
   * `"http://localhost:*"`; null for none set, and then a new session has no `browser` tool unless a check
   * is `kind: "visual"` (it then may open the default origins, localhost and 127.0.0.1 on any port).
   * `headless`: no window (default); false shows Edge.
   */
  browser: { origins: string[] | null; headless: boolean };
};

/** The thinking levels, as Pi names them, and `off`. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;
export type ThinkingSetting = (typeof THINKING_LEVELS)[number];
export const isThinkingSetting = (v: unknown): v is ThinkingSetting => typeof v === "string" && (THINKING_LEVELS as readonly string[]).includes(v);

export type RetroSettings ={ auto: "end" | "off"; minTurns: number; autoApply: boolean };

export const DEFAULT_SETTINGS: Settings = {
  desktop: { graphics: "smooth", autoCollapseOutput: true, suggestions: true, zoom: 1, appearance: DEFAULT_APPEARANCE },
  provider: null,
  model: null,
  thinking: "medium",
  adaptiveThinking: false,
  permissionLevel: DEFAULT_PERMISSION_LEVEL,
  projectFolder: null,
  shell: "powershell",
  sandbox: false,
  // The built-in extensions' core tools are promoted here (tickets 07 and 09 add theirs): the task list's `tasks`.
  tools: { read: true, write: true, edit: true, shell: true, grep: true, find: true, ls: true, result_search: false, web_search: true, interface: "default", core: ["tasks"], lookup: [] },
  search: { gitignore: true },
  warnings: DEFAULT_WARNINGS,
  contextCap: DEFAULT_CONTEXT_CAP,
  contextPolicy: "balanced",
  handoff: DEFAULT_HANDOFF_SETTINGS,
  masking: DEFAULT_MASKING_SETTINGS,
  history: DEFAULT_HISTORY_SETTINGS,
  summarisers: [],
  memory: { recall: true, recallCount: 3, integrity: false },
  // The built-in example extension is off until a config's list leaves it out.
  extensions: { off: ["example"] },
  updates: { check: true },
  record: { requestDeltas: true },
  skills: { off: [], alwaysOn: [], catalogue: "paths" },
  mcp: { off: [] },
  retro: { auto: "end", minTurns: 5, autoApply: false },
  checks: DEFAULT_CHECK_SETTINGS,
  acceptance: [],
  workers: { enabled: true, maxPerRun: null, allowedModels: null },
  worktrees: { setup: null, setupTimeoutSeconds: 600 },
  code: { enabled: true },
  models: DEFAULT_MODELS,
  budgets: { session: null, tree: null, day: null, month: null },
  browser: { origins: null, headless: true },
};

export type SettingSource = "default" | "user" | "project" | "evaluation";

// ------------------------------------------------------------------ schema

/** Says what is wrong with a value, as the end of "has a "<key>" that ...", or undefined when it is right. */
type Check = (value: unknown) => string | undefined;
/** A setting is a leaf with a check; an object of settings is a section. */
type Schema = { [key: string]: Check | Schema };

const share = (off: string): Check => (v) =>
  v === null || (typeof v === "number" && v > 0 && v <= 1)
    ? undefined
    : `is not a share above 0 and at most 1, such as 0.8 for 80%, or null for ${off}`;
const boolean: Check = (v) => (typeof v === "boolean" ? undefined : "is not true or false");
const positiveInteger: Check = (v) => (typeof v === "number" && Number.isInteger(v) && v >= 1 ? undefined : "is not a whole number above zero, such as 3");
const names = (what: string, example: string): Check => (v) =>
  Array.isArray(v) && v.every((name) => typeof name === "string") ? undefined : `is not a list of ${what}, such as ${example}`;
const nameOrNull = (what: string): Check => (v) =>
  v === null || (typeof v === "string" && v.length > 0) ? undefined : `is not ${what}, or null for none`;

const SCHEMA = {
  desktop: { autoCollapseOutput: boolean, suggestions: boolean, graphics: (v) => v === "smooth" || v === "system" ? undefined : "must be smooth or system", zoom: (v) => (ZOOMS as readonly unknown[]).includes(v) ? undefined : `is not a size (${ZOOMS.join(", ")})`, appearance: APPEARANCE_SCHEMA },
  provider: (v) => (v === null || (typeof v === "string" && isProvider(v)) ? undefined : `is not a provider (${PROVIDERS.join(", ")}), or null for none`),
  model: nameOrNull("a model id"),
  adaptiveThinking: boolean,
  thinking: (v) => (isThinkingSetting(v) ? undefined : `is not a thinking level (${THINKING_LEVELS.join(", ")})`),
  permissionLevel: (v) => (typeof v === "string" && isPermissionLevel(v) ? undefined : `is not a permission level (${PERMISSION_LEVELS.join(", ")})`),
  projectFolder: (v) => (v === null || (typeof v === "string" && isAbsolute(v)) ? undefined : "is not the full path of a folder, or null for Quartermaster in your Documents"),
  sandbox: boolean,
  shell: (v) => (typeof v === "string" && (SHELLS as string[]).includes(v) ? undefined : `is not a shell (${SHELLS.join(", ")})`),
  tools: {
    ...(Object.fromEntries(TOOL_NAMES.map((name) => [name, boolean])) as Record<ToolName, Check>),
    result_search: boolean,
    web_search: boolean,
    interface: (v) => (typeof v === "string" && (TOOL_INTERFACES as readonly string[]).includes(v) ? undefined : `is not a tool interface (${TOOL_INTERFACES.join(", ")})`),
    core: names("tool names", '["memory_search"]'),
    lookup: names("built-in tool names", '["ls"]'),
  },
  search: { gitignore: boolean },
  warnings: {
    // A map of amounts by unit, replaced whole: `{}` turns the cost warning off.
    turnCost: (v) => {
      if (typeof v !== "object" || v === null || Array.isArray(v)) return `is not an object of amounts by unit, such as { "USD": 0.5 }`;
      for (const [unit, amount] of Object.entries(v)) {
        if (typeof amount !== "number" || !(amount >= 0)) return `has a "${unit}" that is not an amount of zero or more`;
      }
      return undefined;
    },
    contextShare: share("none"),
  },
  contextPolicy: (v) => v === "full" || v === "balanced" || v === "maximum" ? undefined : "must be full, balanced or maximum",
  contextCap: (v) => (typeof v === "number" && v > 0 && v <= 1 ? undefined : "is not a share above 0 and at most 1, such as 0.9 for 90%"),
  handoff: {
    contextShare: share("off"),
    autoContinue: boolean,
    autoContinueLimit: positiveInteger,
  },
  masking: {
    on: boolean,
    contextShare: share("a share worked out from handoff.contextShare"),
    keep: positiveInteger,
  },
  history: {
    summarise: boolean,
    contextShare: share("a share worked out from handoff.contextShare"),
    keep: positiveInteger,
  },
  summarisers: (v) =>
    Array.isArray(v) && v.every((name) => typeof name === "string" && AVAILABLE_SUMMARISERS.includes(name))
      ? undefined
      : `is not a list of summariser names (${SUMMARISER_NAMES.join(", ")}) or the experimental "${evidenceRule.name}" rule, such as ["bun-test", "tsc"]`,
  memory: {
    recall: boolean,
    recallCount: positiveInteger,
    integrity: boolean,
  },
  extensions: {
    off: (v) => (Array.isArray(v) && v.every((name) => typeof name === "string") ? undefined : 'is not a list of extension names, such as ["example"]'),
  },
  updates: {
    check: boolean,
  },
  record: {
    requestDeltas: boolean,
  },
  skills: {
    off: names("skill names", '["review"]'),
    alwaysOn: names("skill names", '["ponytail"]'),
    catalogue: (v) => (v === "paths" || v === "names" ? undefined : 'is not "paths" or "names"'),
  },
  mcp: {
    off: names("MCP server names", '["github"]'),
  },
  retro: {
    auto: (v) => (v === "end" || v === "off" ? undefined : 'is not "end" or "off"'),
    minTurns: positiveInteger,
    autoApply: boolean,
  },
  checks: {
    list: checkListProblem,
    baseline: boolean,
    tellModel: boolean,
    knownFailures: names("check names", '["e2e"]'),
  },
  acceptance: names("criteria in words", '["The new endpoint is documented"]'),
  workers: {
    enabled: boolean,
    maxPerRun: v => v === null ? undefined : positiveInteger(v),
    allowedModels: v => v === null ? undefined : names("worker models", '["codex/gpt-6-luna"]')(v),
  },
  worktrees: {
    setup: (v) => v === null || (typeof v === "string" && v.trim().length > 0) ? undefined : 'is not a command line, such as "bun install --frozen-lockfile", or null for none',
    setupTimeoutSeconds: positiveInteger,
  },
  code: {
    enabled: boolean,
  },
  models: {
    auto: autoProblem,
    roles: rolesProblem,
    pin: pinProblem,
    fallbacks: fallbacksProblem,
  },
  budgets: {
    session: budgetProblem,
    tree: budgetProblem,
    day: budgetProblem,
    month: budgetProblem,
  },
  browser: {
    origins: (v) => (v === null ? undefined : originListProblem(v)),
    headless: boolean,
  },
} satisfies Schema;

type Leaves<S, Prefix extends string = ""> = {
  [K in keyof S & string]: S[K] extends Check ? `${Prefix}${K}` : Leaves<S[K], `${Prefix}${K}.`>;
}[keyof S & string];

/** A setting's key, dotted: `provider`, `tools.shell`, `handoff.autoContinue`. */
export type SettingKey = Leaves<typeof SCHEMA>;

/** Every setting's key, in the order of the schema. */
export const SETTING_KEYS: SettingKey[] = (function keys(schema: Schema, prefix: string): string[] {
  return Object.entries(schema).flatMap(([key, node]) => (typeof node === "function" ? [prefix + key] : keys(node, `${prefix}${key}.`)));
})(SCHEMA, "") as SettingKey[];

// ------------------------------------------------------------------- files

/** The folder in a project that holds its Quartermaster files. */
export const PROJECT_FOLDER = ".quartermaster";

/** The user's config file: `<Quartermaster home>/config.json`. */
export function userConfigPath(): string {
  return join(qmHome(), "config.json");
}

/** A project's config file: `<folder>/.quartermaster/config.json`. */
export function projectConfigPath(cwd: string): string {
  return join(cwd, PROJECT_FOLDER, "config.json");
}

/**
 * How a project file is listed in `session_start.projectFiles`: its path
 * relative to the session's folder, with forward slashes on every system.
 */
export function projectFileName(...parts: string[]): string {
  return [PROJECT_FOLDER, ...parts].join("/");
}

/** A config file that cannot be used: not JSON, not an object, or a setting of the wrong kind. The message names the file. */
export class ConfigError extends Error {
  constructor(
    readonly file: string,
    what: string,
  ) {
    super(`the config file ${file} ${what}`);
  }
}

// ------------------------------------------------------------------ loader

/** A key in a config file that no setting has. It is kept, and has no effect. */
export type UnknownSetting = { key: string; value: unknown; source: "user" | "project"; file: string };

export type LoadedSettings = {
  /** The values in effect. */
  settings: Settings;
  /** Where each value in effect came from. */
  sources: Record<SettingKey, SettingSource>;
  /** The config files of each layer, whether or not they exist. `project` is undefined when no folder was given. */
  files: { user: string; project?: string };
  /**
   * The project files these settings used, as `session_start.projectFiles`
   * lists them: `.quartermaster/config.json` when the folder has one.
   */
  projectFiles: string[];
  /** Keys no setting has, every layer's, kept with their values. */
  unknown: UnknownSetting[];
  /** One warning line per file with unknown keys, for a client to show once. */
  notices: string[];
};

type Json = Record<string, unknown>;

/** One config file as written; undefined when it does not exist. Throws a `ConfigError` for a file that is not a JSON object. */
export function readConfig(file: string): Json | undefined {
  if (!existsSync(file)) return undefined;
  // Editors on Windows may begin a file with a byte-order mark, which is not JSON.
  const text = readFileSync(file, "utf8").replace(/^﻿/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const fault = jsonFault(text);
    const where = fault ? ` at line ${fault.line}, column ${fault.column}: ${fault.reason}` : `: ${(error as Error).message}`;
    throw new ConfigError(file, `is not valid JSON${where}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ConfigError(file, "is not a JSON object of settings");
  return parsed as Json;
}

const USER_ONLY = new Map([
  ["memory.integrity", "Choose Memory Integrity"],
  ["desktop.autoCollapseOutput", "Choose command output behavior"],
  ["desktop.graphics", "Choose graphics"],
  ["desktop.suggestions", "Choose suggested messages"],
  ["desktop.zoom", "Choose the size"],
  ...Object.keys(APPEARANCE_SCHEMA).map((key) => [`desktop.appearance.${key}`, "Choose your appearance"] as [string, string]),
  ["models.auto", "Approve automatic routing"],
  ["projectFolder", "Choose the default project folder"],
  ["sandbox", "Choose the sandbox"],
]);

/** One policy for project config on disk (notice) and Settings saves (refusal). */
export function projectSettingProblem(user: Settings, key: SettingKey, value: unknown): string | undefined {
  const instruction = USER_ONLY.get(key);
  if (instruction) return `Ignored project ${key}. ${instruction} in your user settings.`;
  if (key === "models.pin" && user.models.pin && user.models.auto?.length)
    return "Kept your pinned model. Only user settings can unpin a model for Auto.";
  // Required checks run under this level; Improvements can rewrite user-level files.
  if (key === "permissionLevel" && PERMISSION_LEVELS.indexOf(value as PermissionLevel) > PERMISSION_LEVELS.indexOf(user.permissionLevel))
    return `Kept permissionLevel ${user.permissionLevel}. The project asks for ${value as string}; choose it in your user settings or with --permissions.`;
  // A project may narrow the skills the user loads automatically, never add one (issue #101).
  if (key === "skills.alwaysOn") {
    const added = projectAlwaysOn(user, value).ignored;
    if (added.length) return `Ignored project skills.alwaysOn names: ${added.join(", ")}. Only your user settings load skills automatically.`;
  }
  if (key === "retro.autoApply" && value === true && !user.retro.autoApply)
    return "Ignored project retro.autoApply. Choose automatic Improvements in your user settings.";
  if (key.startsWith("budgets.")) {
    const limit = user.budgets[key.slice("budgets.".length) as keyof BudgetSettings];
    const proposed = value as Budget | null;
    if (limit?.hard && (!proposed?.hard || proposed.unit !== limit.unit ||
      !!proposed.notional !== !!limit.notional || proposed.amount > limit.amount))
      return `Kept your hard limit for ${key}. The project setting would weaken or replace it.`;
  }
  return undefined;
}

/** A project's `skills.alwaysOn` against the user's: the names it may keep, in the project's order, and those it may not add. */
export function projectAlwaysOn(user: Settings, value: unknown): { kept: string[]; ignored: string[] } {
  const names = Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
  return { kept: names.filter((name) => user.skills.alwaysOn.includes(name)), ignored: names.filter((name) => !user.skills.alwaysOn.includes(name)) };
}

/**
 * Load the settings for a session in `cwd` (or, without it, the defaults and
 * the user's file only). Reads the files afresh on every call. Throws a
 * `ConfigError` naming the file when one cannot be used.
 */
export function loadSettings(cwd?: string): LoadedSettings {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const sources = Object.fromEntries(SETTING_KEYS.map((key) => [key, "default"])) as Record<SettingKey, SettingSource>;
  const unknown: UnknownSetting[] = [];
  const notices: string[] = [];
  const user = userConfigPath();
  const project = cwd === undefined ? undefined : projectConfigPath(cwd);
  const projectFiles: string[] = [];

  const layers: { source: "user" | "project"; file: string }[] = [{ source: "user", file: user }];
  // A session in the folder that holds the Quartermaster home (`~` for `~/.quartermaster`) would
  // read the user's file twice, as both layers; it counts once, as the user's.
  if (project !== undefined && resolve(project).toLowerCase() !== resolve(user).toLowerCase()) layers.push({ source: "project", file: project });

  for (const { source, file } of layers) {
    const config = readConfig(file);
    if (!config) continue;
    // `checks` given as the list itself stands for `checks.list`.
    if (Array.isArray(config.checks)) {
      const wrong = checkListProblem(config.checks);
      if (wrong) throw new ConfigError(file, `has a "checks" that ${wrong}`);
      config.checks = { list: config.checks };
    }
    if (source === "project") projectFiles.push(projectFileName("config.json"));
    const strangers: string[] = [];
    const apply = (values: Json, schema: Schema, target: Json, prefix: string) => {
      for (const [key, value] of Object.entries(values)) {
        const path = prefix + key;
        const node = Object.hasOwn(schema, key) ? schema[key] : undefined;
        if (node === undefined) {
          unknown.push({ key: path, value, source, file });
          strangers.push(path);
        } else if (typeof node === "function") {
          // User-only fields in a project are ignored even when malformed.
          if (source !== "project" || !USER_ONLY.has(path)) {
            const wrong = node(value);
            if (wrong) throw new ConfigError(file, `has a "${path}" that ${wrong}`);
          }
          if (source === "project" && path === "skills.alwaysOn") {
            // Narrowed, not ignored: the names the user chose stay as the project lists them.
            const ignored = projectSettingProblem(settings, path, value);
            if (ignored) notices.push(ignored);
            target[key] = projectAlwaysOn(settings, value).kept;
            sources[path] = source;
            continue;
          }
          if (source === "project") {
            const ignored = projectSettingProblem(settings, path as SettingKey, value);
            if (ignored) {
              notices.push(ignored);
              continue;
            }
          }
          // The checks merge by name (checks/config.ts); every other value replaces the one before it.
          target[key] =
            path === "checks.list"
              ? mergeChecks(target[key] as CheckConfig[], (value as Record<string, unknown>[]).map(filledCheck))
              : value;
          sources[path as SettingKey] = source;
        } else {
          if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ConfigError(file, `has a "${path}" that is not an object`);
          apply(value as Json, node, target[key] as Json, `${path}.`);
        }
      }
    };
    apply(config, SCHEMA, settings as unknown as Json, "");
    if (strangers.length > 0) {
      notices.push(
        `warning: the config file ${file} has ${strangers.length === 1 ? "a setting" : "settings"} Quartermaster does not know, ` +
          `kept and with no effect: ${strangers.map((key) => `"${key}"`).join(", ")}`,
      );
    }
  }
  return { settings, sources, files: { user, ...(project !== undefined ? { project } : {}) }, projectFiles, unknown, notices };
}

// ------------------------------------------------------------------ writer

/** Whether `key` names a setting. */
export function isSettingKey(key: string): key is SettingKey {
  return (SETTING_KEYS as string[]).includes(key);
}

/** A setting's value in one config file's JSON, by its dotted key; undefined when the file does not set it. */
export function valueAt(config: Json | undefined, key: SettingKey): unknown {
  let node: unknown = config;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null || Array.isArray(node) || !Object.hasOwn(node, part)) return undefined;
    node = (node as Json)[part];
  }
  return node;
}

/** A setting's built-in default. */
export function defaultOf(key: SettingKey): unknown {
  return valueAt(DEFAULT_SETTINGS as unknown as Json, key);
}

/** What is wrong with `value` for setting `key`, as "is not ..." (the loader's words), or undefined when it is right. */
export function settingProblem(key: SettingKey, value: unknown): string | undefined {
  let node: Check | Schema = SCHEMA;
  for (const part of key.split(".")) node = (node as Schema)[part]!;
  return (node as Check)(value);
}

/**
 * Set one setting in one config file, or clear it (`value` undefined), keeping
 * every other key, the unknown ones included, in their order. The file is
 * written as 2-space JSON with a final newline; a section left empty by a
 * clear is removed. The file and its folder are made when a value is set;
 * clearing a value from a file that does not exist changes nothing.
 *
 * Throws an `Error` saying why for a value of the wrong kind (nothing is
 * written), and a `ConfigError` for a file that cannot be used as it is.
 */
export function writeSetting(file: string, key: SettingKey, value: unknown): void {
  writeSettings(file, [[key, value]]);
}

/**
 * `writeSetting` for several keys at once: every value is checked before
 * anything is written, and the file is written once, so it holds all of the
 * changes or none of them.
 */
export function writeSettings(file: string, changes: readonly (readonly [SettingKey, unknown])[]): void {
  for (const [key, value] of changes) {
    if (value === undefined) continue;
    const wrong = settingProblem(key, value);
    if (wrong) throw new Error(`"${key}" cannot be ${JSON.stringify(value)}: it ${wrong}`);
  }
  const config = readConfig(file);
  const json = config ?? {};
  let changed = false;
  for (const [key, value] of changes) changed = applySetting(file, json, key, value) || changed;
  if (!changed) return;
  mkdirSync(dirname(file), { recursive: true });
  // Through a temporary file and a rename, so a reader never sees half a file.
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(json, null, 2) + "\n");
  renameSync(temporary, file);
}

/** Sets or clears one key in a parsed config; whether anything changed. */
function applySetting(file: string, json: Json, key: string, value: unknown): boolean {
  const parts = key.split(".");
  const leaf = parts.pop()!;
  // The sections on the way, made when setting; each must be an object.
  const trail: Json[] = [json];
  for (const [i, part] of parts.entries()) {
    const parent = trail.at(-1)!;
    const section = parent[part];
    if (section === undefined) {
      if (value === undefined) return false;
      parent[part] = {};
    } else if (typeof section !== "object" || section === null || Array.isArray(section)) {
      throw new ConfigError(file, `has a "${parts.slice(0, i + 1).join(".")}" that is not an object`);
    }
    trail.push(parent[part] as Json);
  }
  if (value === undefined) {
    if (!Object.hasOwn(trail.at(-1)!, leaf)) return false;
    delete trail.at(-1)![leaf];
    // Sections the clear left empty go too, innermost first.
    for (let i = parts.length - 1; i >= 0; i--) {
      if (Object.keys(trail[i + 1]!).length > 0) break;
      delete trail[i]![parts[i]!];
    }
  } else {
    trail.at(-1)![leaf] = value as Json[string];
  }
  return true;
}
