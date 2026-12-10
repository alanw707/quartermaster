import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BUILTIN_PROMPTS, projectPromptsDir, resolvePrompt, sessionPrompts, toolPromptName, userPromptsDir, type PromptLayer } from "./prompts.ts";
import { ConfigError, loadSettings, projectFileName } from "./settings.ts";
import { SessionMemory } from "./memory/session.ts";
import { Type } from "@mariozechner/pi-ai";
import { TASKS_TOOL, tasksParameters } from "../extensions/tasks/index.ts";
import { chooseShell, DEFAULT_TOOL_OUTPUT_CAP, describeTools, GIT_BASH_NOT_FOUND, toolDefinitions, undescribedTools } from "./tools/index.ts";

/**
 * What a new session in a folder would be told (Settings' Prompts tab, story
 * 45): the system prompt and tool definitions exactly as its first request
 * would send them, with the source of every part. Built the way the Session
 * constructor (runner.ts) builds them for a new session: the folder's
 * settings choose the shell and the tools, `sessionPrompts` resolves the
 * texts. A test holds the two equal byte for byte. Reads every file afresh.
 */

/** A part of the system prompt or a tool's description, and where it came from. */
export type PreviewSource = { name: string; source: string; layer: PromptLayer };

export type PromptPreview = {
  cwd: string;
  /** The system prompt, as the first request would send it. */
  systemPrompt: string;
  /** The tool definitions, in order, as the record and the first request carry them. */
  tools: { name: string; description: string; parameters: unknown }[];
  /** The parts of the system prompt: `SYSTEM.md`, then each `APPEND_SYSTEM.md`; the instruction files `{{instructions}}` stood for; the environment facts. */
  system: PreviewSource;
  appendSystem: PreviewSource[];
  instructions: { path: string; layer: "user" | "folder" }[];
  /** The skills a session would find, in clash order (ticket 06); `{{skills}}` lists those not command-only. */
  skills: { name: string; path: string; layer: "project" | "user"; commandOnly: boolean }[];
  environment: Record<string, string>;
  /** Each tool's description file, by tool name. */
  toolSources: Record<string, PreviewSource>;
  /** Every prompt file there is, resolved for this folder, with the user's and the project's place for it. */
  files: PromptFile[];
  /** As `session_start.projectFiles` would list them. */
  projectFiles: string[];
  /** Warning lines (unknown placeholders, unknown settings). */
  notices: string[];
};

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

/** The prompt preview for a new session in `cwd`, now. Throws a `ConfigError` for a config file that cannot be used, as a session start would. */
export function previewPrompts(cwd: string, now?: Date): PromptPreview {
  const loaded = loadSettings(cwd);
  const { settings } = loaded;
  let shell = chooseShell(settings.shell);
  if (!shell && !settings.tools.shell) shell = { name: settings.shell, program: "bash", recorded: "bash", label: "Git Bash" };
  if (!shell) {
    const file = (loaded.sources.shell === "project" && loaded.files.project) || loaded.files.user;
    throw new ConfigError(file, `has a "shell" that ${GIT_BASH_NOT_FOUND}`);
  }
  const available = undescribedTools({ cwd, outputCap: DEFAULT_TOOL_OUTPUT_CAP, gitignore: settings.search.gitignore }, { on: settings.tools, shell });
  // `{{memory}}` as a session starting now would have it.
  const memory = new SessionMemory({ cwd, ...settings.memory });
  const memoryText = memory.start(now).text;
  const prompts = sessionPrompts({ cwd, shell: shell.label, tools: available.map((tool) => tool.name), memory: memoryText, ...(now ? { now } : {}) });
  const tools = toolDefinitions(describeTools(available, (name) => prompts.toolDescriptions[name]!));
  // The task list's tool (ticket 07), which the built-in extension sends in full after the built-ins when the
  // config names it in `tools.core`. Built here from the extension's own schema and prompt file, without loading it.
  const tasks = !settings.extensions.off.includes(TASKS_TOOL) && settings.tools.core.includes(TASKS_TOOL) ? resolvePrompt(toolPromptName(TASKS_TOOL), cwd) : undefined;
  if (tasks) tools.push({ name: TASKS_TOOL, description: tasks.text, parameters: tasksParameters(Type) });
  // The extension reads its three prompt files whether or not its tool is sent: a project's copies are project files.
  const tasksProjectFiles = settings.extensions.off.includes(TASKS_TOOL)
    ? []
    : [toolPromptName(TASKS_TOOL), "TASKS-REMINDER.md", "TASKS-HANDOFF.md"]
        .filter((name) => resolvePrompt(name, cwd).layer === "project")
        .map((name) => projectFileName("prompts", ...name.split("/")));
  return {
    cwd,
    systemPrompt: prompts.systemPrompt,
    tools,
    system: sourceOf(prompts.system),
    appendSystem: prompts.appendSystem.map(sourceOf),
    instructions: prompts.instructions.map(({ path, layer }) => ({ path, layer })),
    skills: prompts.skills.map(({ name, path, layer, commandOnly }) => ({ name, path, layer, commandOnly })),
    environment: { ...prompts.environment },
    toolSources: Object.fromEntries([...Object.entries(prompts.tools), ...(tasks ? [[TASKS_TOOL, tasks] as const] : [])].map(([tool, prompt]) => [tool, sourceOf(prompt)])),
    files: promptFiles(cwd),
    projectFiles: [...loaded.projectFiles, ...prompts.projectFiles, ...tasksProjectFiles],
    notices: [...loaded.notices, ...prompts.notices, ...memory.notices],
  };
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
