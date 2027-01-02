import { DEFAULT_CONTEXT_CAP, DEFAULT_HANDOFF_SETTINGS, type HandoffSettings } from "./handoff-settings.ts";
import { DEFAULT_MASKING_SETTINGS, type MaskingSettings } from "./context/masking.ts";
import { DEFAULT_HISTORY_SETTINGS, type HistorySettings } from "./context/summary.ts";
import { type StrengthOverrides } from "./agents/strengths.ts";
import { type ProviderName } from "./providers.ts";
import { DEFAULT_PERMISSION_LEVEL, type PermissionLevel } from "./permissions.ts";
import { DEFAULT_WARNINGS, type WarningSettings } from "./warnings.ts";
import { DEFAULT_MODELS, type ModelsSettings } from "./model-roles.ts";
import { type BudgetSettings } from "./budgets.ts";
import { DEFAULT_CHECK_SETTINGS, type CheckSettings } from "./checks/config.ts";
import { DEFAULT_APPEARANCE, type Appearance } from "./appearance.ts";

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
  desktop: { graphics: "smooth" | "system"; autoCollapseOutput: boolean; suggestions: boolean; zoom: number; appearance: Appearance; control: boolean };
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
  agents: { enabled: boolean; off: string[]; providers: ProviderName[]; strengths: StrengthOverrides };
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
  desktop: { graphics: "smooth", autoCollapseOutput: true, suggestions: true, zoom: 1, appearance: DEFAULT_APPEARANCE, control: false },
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
  agents: { enabled: true, off: [], providers: [], strengths: {} },
  workers: { enabled: true, maxPerRun: null, allowedModels: null },
  worktrees: { setup: null, setupTimeoutSeconds: 600 },
  code: { enabled: true },
  models: DEFAULT_MODELS,
  budgets: { session: null, tree: null, day: null, month: null },
  browser: { origins: null, headless: true },
};

export type SettingSource = "default" | "user" | "project" | "evaluation";
