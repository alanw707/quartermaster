import { isAbsolute, join } from "node:path";
import { AVAILABLE_SUMMARISERS, SUMMARISER_NAMES, evidenceRule } from "./context/summarisers.ts";
import { rankingProblem } from "./agents/strengths.ts";
import { isProvider, PROVIDERS } from "./providers.ts";
import { isPermissionLevel, PERMISSION_LEVELS } from "./permissions.ts";
import { autoProblem, fallbacksProblem, pinProblem, rolesProblem } from "./model-roles.ts";
import { budgetProblem } from "./budgets.ts";
import { originListProblem } from "./browser/origins.ts";
import { checkListProblem } from "./checks/config.ts";
import { APPEARANCE_SCHEMA } from "./appearance.ts";
import { ZOOMS } from "./zoom.ts";
import { SHELLS, TOOL_NAMES, type ToolName, TOOL_INTERFACES, THINKING_LEVELS, isThinkingSetting } from "./settings-defaults.ts";

// ------------------------------------------------------------------ schema

/** Says what is wrong with a value, as the end of "has a "<key>" that ...", or undefined when it is right. */
export type Check = (value: unknown) => string | undefined;
/** A setting is a leaf with a check; an object of settings is a section. */
export type Schema = { [key: string]: Check | Schema };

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

export const SCHEMA = {
  desktop: { control: boolean, autoCollapseOutput: boolean, suggestions: boolean, graphics: (v) => v === "smooth" || v === "system" ? undefined : "must be smooth or system", zoom: (v) => (ZOOMS as readonly unknown[]).includes(v) ? undefined : `is not a size (${ZOOMS.join(", ")})`, appearance: APPEARANCE_SCHEMA },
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
  agents: {
    enabled: boolean, off: names("hidden agents", '["editor"]'),
    providers: v => Array.isArray(v) && v.every(p => typeof p === "string" && isProvider(p)) ? undefined : "needs a list of providers",
    strengths: rankingProblem,
  },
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
