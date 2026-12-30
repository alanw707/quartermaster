/**
 * What a session runs on that a continued session takes from its record and a new one from its options and
 * settings (ticket 06; ADR-0006): the folder, shell, permission level, thinking level, tool output cap,
 * preview rules, masking, summarising and tool interface. One place decides each, so the session's
 * constructor only wires what is decided here.
 */
import { dirname } from "node:path";
import type { AgentMessage } from "@mariozechner/pi-agent-core";
import type { TurnUsage } from "./cost.ts";
import type { SessionEvent } from "./record.ts";
import { DEFAULT_PERMISSION_LEVEL, isPermissionLevel, type PermissionLevel } from "./permissions.ts";
import { DEFAULT_TOOL_OUTPUT_CAP, GIT_BASH_NOT_FOUND, chooseShell, type ShellChoice } from "./tools/index.ts";
import { FILE } from "./tools/file-op.ts";
import { ConfigError, type LoadedSettings, type Settings, type ThinkingSetting, type ToolInterface } from "./settings.ts";
import { sessionPreviewRules } from "./context/session-policy.ts";
import { recordedMasking, resolveMasking, type Masking } from "./context/masking.ts";
import { recordedSummarising, resolveSummarising, type Summarising } from "./context/summary.ts";
import { recordedSkillRenderer } from "./skill-refresh.ts";
import { modelInEffect } from "./model-switch.ts";
import type { SessionPrompts } from "./prompts.ts";
import type { Access } from "./workers/jobs.ts";

/** A record to continue that lacks what its requests need, or names a tool this version does not have. Nothing has been written. */
export class UnusableRecord extends Error {}

/** What a continued session runs on, as its record holds it (ticket 06). */
export type Recorded = {
  adaptiveThinking: boolean;
  toolInterface: ToolInterface;
  /** The masking it was started with; null for off, and for a record from before masking. */
  masking: Masking | null;
  /** The history summarising it was started with (ADR-0028); null for off, and for a record from before it. */
  summarising: Summarising | null;
  sessionId: string;
  cwd: string;
  systemPrompt: string;
  renderSystem: SessionPrompts["renderSystem"];
  tools: { name: string; description: string; parameters: any }[];
  toolOutputCap?: number;
  /** The preview rules it was started with; `["cap"]` for a record from before there were any, which is what it ran. */
  previewRules: string[];
  permissionLevel: PermissionLevel;
  /** Its thinking level: `settings.thinking` at start; `off` for a record made before there was one, whose requests sent none. */
  thinking: ThinkingSetting;
  /** The shell its `shell` tool ran in, as `session_start` recorded it (`bash`, `pwsh` or `powershell`). */
  shell?: string;
  /** The tools behind its lookup, by name, as `session_start.lookup` recorded them; empty without a lookup. */
  lookup: string[];
  /** The conversation so far: every message of every turn, in record order, as the provider was sent them. */
  messages: AgentMessage[];
  turns: TurnUsage[];
  /** The auto-continue count the session started with (its `started_from`), carried until the developer types. */
  autoContinueCount: number;
  /** The folders of the skills `session_start` recorded, which `read` may read inside. */
  skillFolders: string[];
};

/**
 * A record's settings and conversation, for a session that continues it.
 * Throws when the record lacks what a request needs, rather than run on
 * settings it did not have.
 */
export function recordedSettings(events: readonly SessionEvent[]): Recorded {
  const start = events.find((event) => event.type === "session_start");
  if (!start) throw new UnusableRecord("the record has no session_start");
  const damaged = (what: string) => new UnusableRecord(`the record of session ${String(start.sessionId)} has ${what}`);
  if (typeof start.sessionId !== "string") throw damaged("no session id");
  if (typeof start.cwd !== "string") throw damaged("no project folder");
  if (typeof start.systemPrompt !== "string") throw damaged("no system prompt");
  if (!Array.isArray(start.tools)) throw damaged("no tool definitions");
  const permissionLevel = String(start.permissionLevel);
  if (!isPermissionLevel(permissionLevel)) throw damaged(`an unknown permission level "${permissionLevel}"`);
  const refreshed = events.findLast(e => e.type === "skills_refreshed");
  const skills = refreshed?.skills ?? start.skills;
  const saved = start.settings as Partial<Settings> | undefined;
  const startedFrom = events.find((event) => event.type === "started_from");
  // The tools behind the lookup: those at start, then those a late source's search added (ticket 08).
  const names = (value: unknown) => (Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : []);
  const lookup = [...names(start.lookup), ...events.filter((event) => event.type === "lookup_added").flatMap((event) => names(event.tools))];
  return {
    lookup,
    adaptiveThinking: saved?.adaptiveThinking === true,
    toolInterface: saved?.tools?.interface ?? "default",
    masking: recordedMasking(start),
    summarising: recordedSummarising(start),
    sessionId: start.sessionId,
    cwd: start.cwd,
    systemPrompt: typeof refreshed?.systemPrompt === "string" ? refreshed.systemPrompt : start.systemPrompt,
    renderSystem: recordedSkillRenderer(start),
    tools: start.tools as Recorded["tools"],
    ...(typeof start.toolOutputCap === "number" ? { toolOutputCap: start.toolOutputCap } : {}),
    previewRules: Array.isArray(start.previewRules) ? start.previewRules.filter((name: unknown): name is string => typeof name === "string") : ["cap"],
    permissionLevel,
    // The level in effect at the end: `session_start`'s, or the last `model_changed`'s (ADR-0018).
    thinking: modelInEffect(events).thinking ?? "off",
    ...(typeof start.shell === "string" ? { shell: start.shell } : {}),
    skillFolders: (Array.isArray(skills) ? skills : [])
      .map((skill: { path?: unknown }) => skill?.path)
      .filter((path): path is string => typeof path === "string")
      .map((path) => dirname(path)),
    messages: events
      .filter((event) => event.type === "user_message" || event.type === "assistant_message" || event.type === "tool_result")
      .map((event) => event.message as AgentMessage),
    turns: events
      .filter((event) => event.type === "turn_usage")
      .map(({ seq: _seq, time: _time, type: _type, ...usage }) => usage as unknown as TurnUsage),
    // A message the developer typed counted automatic Handoffs afresh, as `turn` does; a started session's first message is its Handoff.
    // Messages someone else put there (`by`: an extension's, or a recall note) are not the developer's, and may come before the Handoff (ticket 03).
    autoContinueCount:
      typeof startedFrom?.autoContinueCount === "number" &&
      !events.filter((event) => event.type === "user_message" && event.by === undefined).some((event, i) => i > 0 && event.writtenBy === undefined)
        ? startedFrom.autoContinueCount
        : 0,
  };
}

/** A worker's start as its record holds it (ADR-0023); undefined for a session not started from a brief. */
export function recordedBrief(events: readonly SessionEvent[]): { access: Access } | undefined {
  const from = events.find((event) => event.type === "started_from");
  if (from?.kind !== "brief") return undefined;
  return { access: from.access === "write" ? "write" : "read" };
}

/**
 * The settings a session runs with: those loaded, with a continued session's session-scoped opt-ins kept as
 * recorded, including the tool interface its workers inherit.
 */
export function sessionSettings(loaded: LoadedSettings, recorded: Recorded | undefined): LoadedSettings {
  return recorded ? { ...loaded, settings: { ...loaded.settings, adaptiveThinking: recorded.adaptiveThinking,
    tools: { ...loaded.settings.tools, interface: recorded.toolInterface } } } : loaded;
}

/** What of a session's options the facts are decided from. */
export type FactsOptions = {
  cwd: string;
  permissionLevel?: PermissionLevel;
  thinking?: ThinkingSetting;
  toolOutputCap?: number;
  provider: string;
  model: string;
  /** Whether the session starts from a worker's brief (ADR-0023): its preview rules are not a main session's. */
  brief: boolean;
};

/** What a session runs on, decided once at its start; see `resolveSessionFacts`. */
export type SessionFacts = {
  cwd: string;
  permissionLevel: PermissionLevel;
  thinking: ThinkingSetting;
  shell: ShellChoice;
  /** Whether the shell tool is in the tool set: sent, or behind the lookup. */
  shellOn: boolean;
  toolOutputCap: number;
  previewRules: readonly string[];
  masking: Masking | null;
  summarising: Summarising | null;
  /** The tool interface the built-ins are described for: a continued session's `file` exactly when its record has the `file` tool. */
  toolInterface: ToolInterface;
  /** Whether a read is explained to the model by the evidence it gives (`SeenFiles`). */
  explainReads: boolean;
};

/**
 * Decide what a session runs on (ticket 06; ADR-0006): a continued session (`recorded`) keeps every choice its
 * record holds; a new one takes them from its options, then the settings. Throws, naming what is wrong, when
 * the shell it would run cannot be found: a continued session's as an `UnusableRecord`, a new one's as the
 * `ConfigError` of the file that set it. `settings` are the session's (`sessionSettings`). Reads nothing else
 * but what `findShell` looks for.
 */
export function resolveSessionFacts(
  options: FactsOptions,
  recorded: Recorded | undefined,
  loaded: LoadedSettings,
  chat: boolean,
  findShell: (name: ShellChoice["name"]) => ShellChoice | undefined = chooseShell,
): SessionFacts {
  const { settings } = loaded;
  const cwd = recorded?.cwd ?? options.cwd;
  const permissionLevel = recorded?.permissionLevel ?? options.permissionLevel ?? DEFAULT_PERMISSION_LEVEL;
  const thinking = recorded ? recorded.thinking : (options.thinking ?? settings.thinking);
  // The shell: a continued session keeps the shell it recorded; a new one takes it from the settings, and a
  // `bash` setting without Git Bash stops the session here, naming the file that set it. Not when the shell
  // tool is off, as nothing would run in it.
  const shellName = chat ? "powershell" : recorded ? (recorded.shell === "bash" ? "bash" : "powershell") : settings.shell;
  const shellOn = recorded ? recorded.tools.some((t) => t.name === "shell") || recorded.lookup.includes("shell") : settings.tools.shell;
  let shell = findShell(shellName);
  if (!shell && !shellOn) shell = { name: shellName, program: "bash", recorded: "bash", label: "Git Bash" };
  if (!shell) {
    if (recorded) throw new UnusableRecord(`the session ran its shell tool in Git Bash, and ${GIT_BASH_NOT_FOUND}`);
    const source = loaded.sources.shell;
    throw new ConfigError((source === "project" && loaded.files.project) || loaded.files.user, `has a "shell" that ${GIT_BASH_NOT_FOUND}`);
  }
  // Today's setting, for a continued session too: it is the user's word on what commands may do now (ADR-0035).
  if (settings.sandbox && shellOn && !chat) {
    if (shell.name === "bash") {
      const problem = "that Git Bash cannot run in. Set \"shell\" to \"powershell\", or switch the sandbox off";
      if (recorded) throw new UnusableRecord(`the session runs its commands in Git Bash, and "sandbox" is on, ${problem}`);
      throw new ConfigError(loaded.files.user, `has a "sandbox" ${problem}`);
    }
    shell = { ...shell, sandbox: true };
  }
  const toolOutputCap = recorded?.toolOutputCap ?? options.toolOutputCap ?? DEFAULT_TOOL_OUTPUT_CAP;
  // Continuations always keep the recorded choices. Explicit knobs override
  // Maximum defaults. Full is the literal capped baseline, including on replay.
  const full = settings.contextPolicy === "full";
  const maximum = settings.contextPolicy === "maximum";
  const masking = maximum && loaded.sources["masking.on"] === "default" ? { ...settings.masking, on: true } : settings.masking;
  const previewRules = recorded?.previewRules ?? sessionPreviewRules(loaded, options.provider, options.model, !chat && !options.brief);
  // The tool interface (milestone 7B, ticket 05): a new session's `tools.interface`; a continued one has the `file` tool
  // exactly when its record does, and its recorded descriptions whatever they were (ADR-0006).
  const toolInterface = recorded ? (recorded.tools.some((definition) => definition.name === FILE) ? "file" : "default") : settings.tools.interface;
  const explainReads = previewRules.includes("evidence") && toolInterface !== "file" &&
    (recorded ? recorded.tools.some(t => t.name === "read") : settings.tools.read && !settings.tools.lookup.includes("read"));
  return {
    cwd,
    permissionLevel,
    thinking,
    shell,
    shellOn,
    toolOutputCap,
    previewRules,
    masking: recorded ? recorded.masking : full ? null : resolveMasking(masking, settings.handoff.contextShare, maximum),
    summarising: recorded ? recorded.summarising : full ? null : resolveSummarising(settings.history, settings.handoff.contextShare),
    toolInterface,
    explainReads,
  };
}
