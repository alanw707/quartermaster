import { sessionPreviewRules } from "./context/session-policy.ts";
import { defaultModel } from "./model-roles.ts";
import { compactDefinition } from "./tools/compact.ts";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { FileOutputStore, outputsDir } from "./context/output-store.ts";
import { loadExtensions } from "./extensions.ts";
import { BUILTIN_SOURCE, catalogueText, compactSearch, createLookup, evidencePlacement, splitTools, TOOL_SEARCH, USE_TOOL } from "./lookup.ts";
import { userMemoryDir } from "./memory/files.ts";
import { SessionMemory } from "./memory/session.ts";
import type { SystemSpan } from "./prompt-provenance.ts";
import { pinsOnly, BUILTIN_PROMPTS, projectPromptsDir, resolvePrompt, sessionPrompts, userPromptsDir, type PromptLayer } from "./prompts.ts";
import { ConfigError, loadSettings } from "./settings.ts";
import { alwaysOnSkills, discoverSkills } from "./skills.ts";
import { chooseShell, DEFAULT_TOOL_OUTPUT_CAP, Jobs, describeTools, GIT_BASH_NOT_FOUND, toolDefinitions, undescribedTools } from "./tools/index.ts";
import { discoverWorkflows } from "./workflows/file.ts";
import { STAGE_DONE, STAGE_DONE_PARAMETERS } from "./workflows/tool.ts";
import { DELEGATE, delegateParameters } from "./workers/delegate.ts";
import { agentChoices, leftOutNotice, loadAgents } from "./agents/profiles.ts";
import type { ProviderName } from "./providers.ts";
import { canSearch, WEB_SEARCH, WEB_SEARCH_PARAMETERS } from "./web/search.ts";
import { CODE_TOOL_NAMES, CODE_TOOL_PARAMETERS } from "./code/tools.ts";
import { hasTypeScript } from "./code/typescript.ts";
import { BROWSER, BROWSER_PARAMETERS, browserWanted } from "./browser/tool.ts";

/**
 * What a new session in a folder would be told (Settings' Prompts tab, story
 * 45; milestone five, ticket 11): the system prompt and tool definitions
 * exactly as its first request would send them, with the source of every
 * part. Built the way the Session constructor (runner.ts) builds them for a
 * new session: the folder's settings choose the shell and the tools, its
 * extensions are loaded (their factories run, as at a start) for their tools
 * and the lookup, the skills and memory are found, and `sessionPrompts`
 * resolves the texts. A test holds the two equal byte for byte. Reads every
 * file afresh.
 */

/** A part of the system prompt or a tool's description, and where it came from. */
export type PreviewSource = { name: string; source: string; layer: PromptLayer };

export type PromptPreview = {
  cwd: string;
  /** The system prompt, as the first request would send it. */
  systemPrompt: string;
  /** The tool definitions, in order, as the record and the first request carry them. */
  tools: { name: string; description: string; parameters: unknown }[];
  /** Actual sent ranges, in order, using offsets into `systemPrompt`. */
  systemSpans: SystemSpan[];
  /** The selected base (even if it sends no text), and sources of the fragments that send text. */
  system: PreviewSource;
  persona: PreviewSource | null;
  skillsHeading: PreviewSource | null;
  appendSystem: PreviewSource[];
  instructions: { path: string; layer: "user" | "folder" }[];
  /**
   * Discovered skills in clash order; `sent` marks entries in the system catalogue, `alwaysOn` those whose
   * bodies the system prompt holds instead (issue #101).
   */
  skills: { name: string; path: string; layer: "project" | "user"; commandOnly: boolean; sent: boolean; alwaysOn: boolean }[];
  /** Startup memory, if sent (text of a single inclusion, even if repeated). */
  memory: { text: string; index: PreviewMemory[]; pinned: PreviewMemory[] };
  /**
   * What `tool_search`'s `{{catalogue}}` stands for (ticket 02), and its lines' sources: each source of
   * the tools behind the lookup with their count, and the MCP servers whose tools a search lists later.
   * Null when nothing is behind the lookup, so neither `tool_search` nor `use_tool` is sent.
   */
  catalogue: { text: string; sources: { source: string; by?: string; tools: string[] }[]; late: { source: string; by: string }[] } | null;
  /** The extensions a session would load, in order (ticket 01). */
  extensions: { name: string; layer: PromptLayer; path: string }[];
  environment: Record<string, string>;
  /** Each tool's description: its prompt file, or for an extension's tool the extension (`name` is the extension's). */
  toolSources: Record<string, PreviewSource>;
  /** Every prompt file there is, resolved for this folder, with the user's and the project's place for it. */
  files: PromptFile[];
  /** As `session_start.projectFiles` would list them. */
  projectFiles: string[];
  /** Warning lines (unknown placeholders, unknown settings). */
  notices: string[];
};

export type PreviewMemory = { id: string; path: string; layer: "user" | "project" };

/** A prompt file by name: where it resolves from now, and the file at each layer that could replace the built-in. */
export type PromptFile = {
  name: string;
  source: string;
  layer: PromptLayer;
  user: { path: string; exists: boolean };
  project: { path: string; exists: boolean };
};

const sourceOf = ({ name, source, layer }: PreviewSource): PreviewSource => ({ name, source, layer });

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Whose memory a file is: the user's when it is in the user's folder, otherwise the project's. */
const memoryLayer = (path: string): "user" | "project" =>
  resolve(dirname(path)).toLowerCase() === resolve(userMemoryDir()).toLowerCase() ? "user" : "project";

/** The preview's notice when a new session would get no memory tools (ADR-0016). */
export const NO_MEMORY_NOTICE = "memory_search and memory_get are not sent: there is no memory or Handoff for this folder yet. A session that starts once there is gets them.";

/**
 * The prompt preview for a new session in `cwd`, now. Throws a `ConfigError`
 * for a config file that cannot be used, and an `ExtensionError` for an
 * extension that cannot be loaded, as a session start would.
 */
export async function previewPrompts(cwd: string, now?: Date, desktop = false): Promise<PromptPreview> {
  const loaded = loadSettings(cwd);
  const { settings } = loaded;
  let shell = chooseShell(settings.shell);
  if (!shell && !settings.tools.shell) shell = { name: settings.shell, program: "bash", recorded: "bash", label: "Git Bash" };
  if (!shell) {
    const file = (loaded.sources.shell === "project" && loaded.files.project) || loaded.files.user;
    throw new ConfigError(file, `has a "shell" that ${GIT_BASH_NOT_FOUND}`);
  }
  const extensions = await loadExtensions({ cwd, settings: loaded, model: "preview", sessionId: "prompt-preview" });
  try {
    // `{{memory}}` as a session starting now would have it, and the memory tools only when there is memory (ADR-0016).
    const memory = new SessionMemory({ cwd, ...settings.memory });
    const hasMemory = memory.exists(now);
    const available = undescribedTools(
      { cwd, outputCap: DEFAULT_TOOL_OUTPUT_CAP, gitignore: settings.search.gitignore },
      // `result_search` as `tools.result_search` says; its store is never opened here, as nothing runs.
      { on: settings.tools, shell, ...(hasMemory ? { memory } : {}), jobs: new Jobs(), ...(settings.tools.result_search ? { outputs: () => new FileOutputStore(outputsDir("prompt-preview")) } : {}), fileTool: settings.tools.interface === "file" },
    );
    const memoryStart = memory.selectStartup(now, pinsOnly(cwd, settings.memory));
    const found = discoverSkills(cwd, settings.skills.off);
    const loading = alwaysOnSkills(found.skills, settings.skills.alwaysOn, settings.skills.off);
    // The agents a chief would be offered, with what it would say about them.
    const agents = settings.workers.enabled && settings.agents.enabled ? loadAgents(cwd, extensions.agents, settings.skills.alwaysOn, settings.agents.off) : { agents: [], notices: [], projectFiles: [] };
    const leftOut = agentChoices(agents.agents).leftOut;
    const agentNotices = [...agents.notices, ...(leftOut.length ? [leftOutNotice(leftOut)] : [])];
    // The tool set as the Session constructor makes it: extension tools after the built-ins, behind the
    // lookup unless `tools.core` names them, and `tool_search` and `use_tool` when anything is behind it.
    const extensionTools = extensions.tools.map(({ readOnly: _r, by: _b, core: _c, ...tool }) => tool);
    const toolSource = (name: string) => extensions.tools.find((tool) => tool.name === name)?.source ?? BUILTIN_SOURCE;
    const sourced = <T extends { name: string }>(tools: readonly T[]) => tools.map((tool) => ({ tool, source: toolSource(tool.name) }));
    const lateNames = extensions.toolSources.map((source) => source.name);
    const selected = defaultModel(settings);
    const evidence = sessionPreviewRules(loaded, selected?.provider ?? settings.provider ?? "", selected?.model ?? settings.model ?? "", true).includes("evidence");
    const placement = evidencePlacement(available, extensionTools, settings.tools, lateNames, evidence);
    const split = splitTools(available, extensionTools, placement.lists);
    const lookupNames = split.hidden.length > 0 || lateNames.length > 0 ? [TOOL_SEARCH, USE_TOOL] : [];
    // `browser` before `delegate`, when the config approves origins or has a visual check (milestone fourteen).
    const browserNames = browserWanted(settings) ? [BROWSER] : [];
    const provider = selected?.provider ?? settings.provider;
    const webNames = settings.tools.web_search && (!provider || canSearch({ provider: provider as ProviderName })) ? [WEB_SEARCH] : [];
    // `delegate` last, as a new chief sends it (milestone ten).
    const stageNames = desktop || discoverWorkflows(cwd).workflows.length ? [STAGE_DONE] : [];
    const delegateNames = settings.workers.enabled ? [DELEGATE] : [];
    // The code tools right before it, in a folder that holds TypeScript, unless `code.enabled` is off (milestone eleven; ADR-0025).
    const codeNames = settings.code.enabled && hasTypeScript(cwd) ? [...CODE_TOOL_NAMES] : [];
    const catalogue = catalogueText(sourced(split.hidden), lateNames);
    const extra = [
      ...codeNames.map(name => ({ name, parameters: CODE_TOOL_PARAMETERS[name] })),
      ...browserNames.map(name => ({ name, parameters: BROWSER_PARAMETERS })),
      ...webNames.map(name => ({ name, parameters: WEB_SEARCH_PARAMETERS })),
      ...delegateNames.map(name => ({ name, parameters: delegateParameters(settings.models.roles, agents.agents) })),
      ...stageNames.map(name => ({ name, parameters: STAGE_DONE_PARAMETERS })),
    ];
    const prompts = sessionPrompts({
      cwd,
      shell: shell.label,
      tools: [...available.map((tool) => tool.name), ...lookupNames, ...codeNames, ...browserNames, ...webNames, ...delegateNames, ...stageNames],
      catalogue,
      skills: found,
      alwaysOn: loading.skills,
      skillCatalogue: settings.skills.catalogue,
      memory: memoryStart.text,
      evidence,
      codexPrefixTools: evidence && (selected?.provider ?? settings.provider) === "codex" ? [...split.sent, ...extra] : undefined,
      offerAgents: !!agents.agents.length,
      shortDescriptions: settings.tools.interface === "short",
      ...(now ? { now } : {}),
    });
    const descriptions = prompts.toolDescriptions;
    const { sent, hidden } = splitTools(describeTools(available, (name) => descriptions[name]!, prompts.compactHints), extensionTools, placement.lists);
    const visible = placement.compact ? sent.map(compactSearch) : sent;
    const lookup = lookupNames.length > 0 ? createLookup(sourced(hidden), { toolSearch: descriptions[TOOL_SEARCH]!, useTool: descriptions[USE_TOOL]! }) : undefined;
    const described = extra.map(({ name, parameters }) => ({ name, description: descriptions[name]!, parameters }));
    const tools = [...toolDefinitions([...(settings.tools.interface === "compact" ? visible.map(compactDefinition) : visible), ...(lookup?.tools ?? [])]), ...described];

    const extensionOf = (by: string) => extensions.sources.find((source) => source.name === by);
    const extensionToolSources = Object.fromEntries(
      extensions.tools
        .filter((tool) => tools.some((definition) => definition.name === tool.name))
        .flatMap((tool) => {
          const extension = extensionOf(tool.by);
          return extension ? [[tool.name, { name: extension.name, source: extension.path, layer: extension.layer }]] : [];
        }),
    );
    const bySource = new Map<string, { source: string; by?: string; tools: string[] }>();
    for (const { tool, source } of sourced(split.hidden)) {
      const entry = bySource.get(source) ?? { source, ...(extensions.tools.find((t) => t.name === tool.name) ? { by: extensions.tools.find((t) => t.name === tool.name)!.by } : {}), tools: [] };
      entry.tools.push(tool.name);
      bySource.set(source, entry);
    }
    const memoryRefs = (refs: readonly { id: string; path: string }[]) => refs.map(({ id, path }) => ({ id, path, layer: memoryLayer(path) }));
    const hasSpan = (kind: SystemSpan["kind"]) => prompts.systemSpans.some(span => span.kind === kind);
    const hasSkills = hasSpan("skills_catalogue");
    return {
      cwd,
      systemPrompt: prompts.systemPrompt,
      systemSpans: prompts.systemSpans,
      tools,
      system: sourceOf(prompts.system),
      persona: prompts.persona ? sourceOf(prompts.persona) : null,
      skillsHeading: prompts.skillsHeading ? sourceOf(prompts.skillsHeading) : null,
      appendSystem: prompts.appendSystem.map(sourceOf),
      instructions: prompts.instructions.map(({ path, layer }) => ({ path, layer })),
      skills: prompts.skills.map(({ name, path, layer, commandOnly }) => {
        const alwaysOn = prompts.alwaysOn.some((skill) => skill.path === path);
        return { name, path, layer, commandOnly, sent: hasSkills && !commandOnly && !alwaysOn, alwaysOn };
      }),
      memory: hasSpan("startup_memory")
        ? { text: memoryStart.text.trimEnd(), index: memoryRefs(memoryStart.recorded.index), pinned: memoryRefs(memoryStart.recorded.pinned) }
        : { text: "", index: [], pinned: [] },
      catalogue: lookupNames.length > 0 ? { text: catalogue, sources: [...bySource.values()], late: extensions.toolSources.map(({ name, by }) => ({ source: name, by })) } : null,
      extensions: extensions.sources.map(({ name, layer, path }) => ({ name, layer, path })),
      environment: { ...prompts.environment },
      toolSources: { ...Object.fromEntries(Object.entries(prompts.tools).map(([tool, prompt]) => [tool, sourceOf(prompt)])), ...extensionToolSources },
      files: promptFiles(cwd),
      projectFiles: [...loaded.projectFiles, ...agents.projectFiles, ...prompts.projectFiles, ...extensions.projectFiles],
      notices: [...loaded.notices, ...prompts.notices, ...loading.notices, ...agentNotices, ...memory.notices, ...(hasMemory ? [] : [NO_MEMORY_NOTICE])],
    };
  } finally {
    extensions.close();
    await extensions.cleanup();
  }
}

/** Every prompt file (each built-in's name), resolved for `cwd`. */
export function promptFiles(cwd: string): PromptFile[] {
  return Object.keys(BUILTIN_PROMPTS).map((name) => {
    const user = join(userPromptsDir(), name);
    const project = join(projectPromptsDir(cwd), name);
    const { source, layer } = resolvePrompt(name, cwd);
    return { name, source, layer, user: { path: user, exists: isFile(user) }, project: { path: project, exists: isFile(project) } };
  });
}

/**
 * Copy a built-in prompt file to the user's or the project's prompts folder,
 * where it replaces the built-in and can be changed. Refuses a name with no
 * built-in and a file that is already there (it is never overwritten).
 * Returns the file written.
 */
export function copyBuiltinPrompt(name: string, layer: "user" | "project", cwd?: string): string {
  const text = BUILTIN_PROMPTS[name];
  if (text === undefined) throw new Error(`there is no built-in prompt file named ${name}`);
  if (layer === "project" && cwd === undefined) throw new Error("a project copy needs the project's folder");
  const file = join(layer === "user" ? userPromptsDir() : projectPromptsDir(cwd!), name);
  if (existsSync(file)) throw new PromptFileExists(file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

export class PromptFileExists extends Error {
  constructor(readonly file: string) {
    super(`${file} already exists; it is not overwritten`);
  }
}
