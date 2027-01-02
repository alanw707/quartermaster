/**
 * The session's tool set as one list (ADR-0006): every tool a session has, from each of its families, as a
 * `ToolSpec`. A new session sends the specs that are on, in family order then each family's own order, and a
 * continued one finds each recorded definition's tool in the same list, by name. The families' on-rules are
 * here too (`familiesOn`), each the same for every family: a continued session has a family exactly when its
 * recorded tool set does; a new one by its settings and folder.
 */
import type { AgentTool } from "@mariozechner/pi-agent-core";
import type { ReadOnly } from "./index.ts";
import type { Settings } from "../settings.ts";
import { compactRecorded } from "./compact.ts";

/** Where a tool comes from. The order is the order families are sent in (ADR-0006): changing it changes every prefix. */
export const FAMILY_ORDER = ["builtin", "extension", "lookup", "code", "browser", "web", "delegate", "stage_done", "windows_desktop"] as const;
export type ToolFamily = (typeof FAMILY_ORDER)[number];

/** A recorded tool definition, as `session_start.tools` holds it. */
export type ToolDefinition = { name: string; description: string; parameters: any };

/** What a spec makes its tool for: a new session's (no `definition`), or a continued one's recorded `definition`. */
export type ToolMake = { definition?: ToolDefinition };

/** One tool of a session's tool set. */
export type ToolSpec = {
  name: string;
  family: ToolFamily;
  /** Its place within its family. */
  order: number;
  /** Whether a new session sends it in full: its family is on and it is not behind the lookup. */
  enabled(): boolean;
  /** The tool as sent: described for a new session, or with its recorded definition for a continued one. */
  make(ctx: ToolMake): AgentTool<any>;
  /**
   * Whether its calls change nothing: what the tool declares (tools/index.ts `ReadOnly`), or for an extension's
   * tool the `readOnly` it was registered with.
   */
  readOnly: ReadOnly | boolean | undefined;
  /** Applied to the made tool, in a new session and a continued one alike. */
  wrap?: (tool: AgentTool<any>) => AgentTool<any>;
};

/** Sorted as sent: by family (`FAMILY_ORDER`), then by each spec's `order`. Stable. */
export function arrange(specs: readonly ToolSpec[]): ToolSpec[] {
  const rank = (spec: ToolSpec) => FAMILY_ORDER.indexOf(spec.family);
  return [...specs].sort((a, b) => rank(a) - rank(b) || a.order - b.order);
}

const made = (spec: ToolSpec, ctx: ToolMake) => (spec.wrap ? spec.wrap(spec.make(ctx)) : spec.make(ctx));

/** A new session's tool set: the specs that are on, in the order sent, made and wrapped. */
export function sentTools(specs: readonly ToolSpec[]): AgentTool<any>[] {
  return arrange(specs.filter((spec) => spec.enabled())).map((spec) => made(spec, {}));
}

/**
 * A continued session's tool set: each recorded definition's tool, in the record's order, sent with that
 * definition. A name no spec has is `missing`'s to refuse. Where two families have a tool by one name, the
 * earlier family's is taken.
 */
export function restoredTools(definitions: readonly ToolDefinition[], specs: readonly ToolSpec[], missing: (name: string) => never): AgentTool<any>[] {
  const ordered = arrange(specs);
  return definitions.map((definition) => {
    const spec = ordered.find((each) => each.name === definition.name);
    if (!spec) return missing(definition.name);
    return made(spec, { definition });
  });
}

/** Specs for a family's tools, in the order given, each sent when `enabled` says so. */
export function familySpecs<T extends { name: string; readOnly?: ReadOnly }>(
  family: ToolFamily,
  tools: readonly T[],
  make: (tool: T, ctx: ToolMake) => AgentTool<any>,
  options: { enabled?: (tool: T) => boolean; readOnly?: (tool: T) => ReadOnly | boolean | undefined; wrap?: (tool: AgentTool<any>) => AgentTool<any> } = {},
): ToolSpec[] {
  return tools.map((tool, order) => ({
    name: tool.name,
    family,
    order,
    enabled: () => options.enabled?.(tool) ?? true,
    make: (ctx) => make(tool, ctx),
    readOnly: options.readOnly ? options.readOnly(tool) : tool.readOnly,
    ...(options.wrap ? { wrap: options.wrap } : {}),
  }));
}

/** A tool with a recorded definition in place of its own description and parameters. */
export function withDefinition<T extends AgentTool<any>>(tool: T, definition: ToolDefinition): T {
  return { ...tool, description: definition.description, parameters: definition.parameters };
}

/** What the families' on-rules read of a session at its start. */
export type FamilyContext = {
  /** A continued session's recorded tool set and lookup; undefined for a new session. */
  recorded: { tools: readonly { name: string; parameters?: any }[] } | undefined;
  settings: Settings;
  /** A worker's (ADR-0023): one level, so never `delegate` nor `stage_done`. */
  worker: boolean;
  /** A chief served to the desktop (`onWorker`): it has `stage_done` whatever its folder holds. */
  chief: boolean;
  /** Whether the Handoff the session starts from carries a workflow (milestone thirteen, ticket 05). */
  carriesWorkflow: boolean;
  /** Whether there is anything for the memory tools to find (ADR-0016). Asked only for a new session. */
  memoryExists(): boolean;
  /** Whether the folder holds TypeScript (ADR-0025). Asked only for a new session with `code.enabled`. */
  hasTypeScript(): boolean;
  /** Whether the folder has workflows (milestone thirteen). Asked only for a new session that needs to know. */
  hasWorkflows(): boolean;
  /** Whether the settings want the browser (ADR-0029). */
  browserWanted(): boolean;
  /** Whether the session's provider can search the web (ADR-0031). */
  canSearch(): boolean;
  /** Whether a name is one of the code tools'. */
  isCodeTool(name: string): boolean;
};

/** Which families, and which optional built-ins, a session has; see `familiesOn`. */
export type FamiliesOn = {
  /** The memory tools (ADR-0015, ADR-0016). */
  memory: boolean;
  /** `job` (milestone seven): without it, a timed-out command is stopped. */
  jobs: boolean;
  /** `result_search` offered (milestone 7B): a continued session keeps it only when its record has it. */
  resultSearch: boolean;
  /** The code tools (milestone eleven; ADR-0025). */
  code: boolean;
  /** `browser` (milestone fourteen; ADR-0029). */
  browser: boolean;
  /** `web_search` (ADR-0031). */
  web: boolean;
  /** `delegate` (milestone ten). */
  delegate: boolean;
  /** `stage_done` (milestone thirteen). */
  stageDone: boolean;
  /** The compact interface's `edit` and `tasks` arguments (tools/compact.ts). */
  compact: boolean;
};

/**
 * Which families a session has (ADR-0006). A continued session has each exactly when its recorded tool set
 * does, its folder or settings changed or not; a new session by its settings and folder. Never a worker's
 * `delegate` or `stage_done`: one level (ADR-0023).
 */
export function familiesOn(ctx: FamilyContext): FamiliesOn {
  const { recorded, settings } = ctx;
  const has = (owns: (name: string) => boolean) => recorded!.tools.some((definition) => owns(definition.name));
  const named = (name: string) => (other: string) => other === name;
  return {
    memory: recorded !== undefined || ctx.memoryExists(),
    jobs: !recorded || has(named("job")),
    resultSearch: recorded !== undefined || settings.tools.result_search,
    code: recorded ? has(ctx.isCodeTool) : settings.code.enabled && ctx.hasTypeScript(),
    browser: recorded ? has(named("browser")) : ctx.browserWanted(),
    web: recorded ? has(named("web_search")) : settings.tools.web_search && ctx.canSearch(),
    delegate: !ctx.worker && (recorded ? has(named("delegate")) : settings.workers.enabled),
    stageDone: !ctx.worker && (recorded ? has(named("stage_done")) : ctx.chief || ctx.hasWorkflows() || ctx.carriesWorkflow),
    compact: recorded
      ? compactRecorded(recorded.tools)
      : settings.tools.interface === "compact",
  };
}
