import { captureSkillLayout, promptBuilder, type SkillLayout } from "./skill-refresh.ts";
import type { SystemSpan } from "./prompt-provenance.ts";
import { existsSync, readFileSync, statSync } from "node:fs";
import { release, version } from "node:os";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import { agentsHome, copilotHome, qmHome } from "./paths.ts";
import { PROJECT_FOLDER, projectFileName } from "./settings.ts";
import { discoverSkills, skillsText, type FoundSkills, type Skill } from "./skills.ts";
// The built-in texts, embedded in the executable as text (as prices/ is), so `qm.exe` needs no file beside it.
import builtinSystem from "../prompts/SYSTEM.md" with { type: "text" };
import builtinPersona from "../prompts/PERSONA.md" with { type: "text" };
import builtinSkillsHeading from "../prompts/SKILLS-HEADING.md" with { type: "text" };
// Issue #101: the heading for `skills.catalogue: "names"`, and the one over always-on skills' bodies.
import builtinSkillsHeadingNames from "../prompts/SKILLS-HEADING-NAMES.md" with { type: "text" };
import builtinAlwaysOnHeading from "../prompts/ALWAYS-ON-HEADING.md" with { type: "text" };
import builtinHandoff from "../prompts/HANDOFF.md" with { type: "text" };
import builtinHandoffRules from "../prompts/HANDOFF-RULES.md" with { type: "text" };
import builtinRetro from "../prompts/RETRO.md" with { type: "text" };
import builtinRead from "../prompts/tools/read.md" with { type: "text" };
import builtinWrite from "../prompts/tools/write.md" with { type: "text" };
import builtinEdit from "../prompts/tools/edit.md" with { type: "text" };
import builtinShell from "../prompts/tools/shell.md" with { type: "text" };
import builtinGrep from "../prompts/tools/grep.md" with { type: "text" };
import builtinFind from "../prompts/tools/find.md" with { type: "text" };
import builtinLs from "../prompts/tools/ls.md" with { type: "text" };
import builtinJob from "../prompts/tools/job.md" with { type: "text" };
import builtinResultSearch from "../prompts/tools/result_search.md" with { type: "text" };
import builtinMemorySearch from "../prompts/tools/memory_search.md" with { type: "text" };
import builtinMemoryGet from "../prompts/tools/memory_get.md" with { type: "text" };
import builtinToolSearch from "../prompts/tools/tool_search.md" with { type: "text" };
import builtinUseTool from "../prompts/tools/use_tool.md" with { type: "text" };
// The task list's (ticket 07): the built-in extension reads them through `qm.prompt`.
import builtinTasks from "../prompts/tools/tasks.md" with { type: "text" };
import builtinTasksReminder from "../prompts/TASKS-REMINDER.md" with { type: "text" };
import builtinTasksHandoff from "../prompts/TASKS-HANDOFF.md" with { type: "text" };
// Delegating (milestone ten): the chief's tool, and the framing of a worker's brief.
import builtinDelegate from "../prompts/tools/delegate.md" with { type: "text" };
import compactWorker from "../prompts/WORKER-COMPACT.md" with { type: "text" };
import builtinWorker from "../prompts/WORKER.md" with { type: "text" };
// Code intelligence (milestone eleven): resident where the folder holds TypeScript (ADR-0025).
import builtinDefinition from "../prompts/tools/definition.md" with { type: "text" };
import builtinReferences from "../prompts/tools/references.md" with { type: "text" };
import builtinDiagnostics from "../prompts/tools/diagnostics.md" with { type: "text" };
import builtinRename from "../prompts/tools/rename.md" with { type: "text" };
// The tool-interface comparison (milestone 7B, ticket 05): the `file` tool, and the shortened descriptions (`tools.interface`).
import builtinFile from "../prompts/tools/file.md" with { type: "text" };
import shortRead from "../prompts/tools/short/read.md" with { type: "text" };
import evidenceRead from "../prompts/tools/evidence/read.md" with { type: "text" };
import evidenceEdit from "../prompts/tools/evidence/edit.md" with { type: "text" };
import evidenceWrite from "../prompts/tools/evidence/write.md" with { type: "text" };
import shortWrite from "../prompts/tools/short/write.md" with { type: "text" };
import shortEdit from "../prompts/tools/short/edit.md" with { type: "text" };
import shortShell from "../prompts/tools/short/shell.md" with { type: "text" };
import shortGrep from "../prompts/tools/short/grep.md" with { type: "text" };
import shortFind from "../prompts/tools/short/find.md" with { type: "text" };
import shortLs from "../prompts/tools/short/ls.md" with { type: "text" };
import shortJob from "../prompts/tools/short/job.md" with { type: "text" };
import shortResultSearch from "../prompts/tools/short/result_search.md" with { type: "text" };
import shortMemorySearch from "../prompts/tools/short/memory_search.md" with { type: "text" };
import shortMemoryGet from "../prompts/tools/short/memory_get.md" with { type: "text" };
import shortToolSearch from "../prompts/tools/short/tool_search.md" with { type: "text" };
import shortUseTool from "../prompts/tools/short/use_tool.md" with { type: "text" };
import shortDelegate from "../prompts/tools/short/delegate.md" with { type: "text" };
import shortDefinition from "../prompts/tools/short/definition.md" with { type: "text" };
import shortReferences from "../prompts/tools/short/references.md" with { type: "text" };
import shortDiagnostics from "../prompts/tools/short/diagnostics.md" with { type: "text" };
import shortRename from "../prompts/tools/short/rename.md" with { type: "text" };
// Workflows (milestone thirteen): how the model says a stage is done.
import builtinStageDone from "../prompts/tools/stage_done.md" with { type: "text" };
// The session's browser (milestone fourteen, ADR-0029).
import builtinWebSearch from "../prompts/tools/web_search.md" with { type: "text" };
import builtinBrowser from "../prompts/tools/browser.md" with { type: "text" };

/**
 * Prompt files (ADR-0012): every text the model reads comes from a file.
 *
 * The built-in texts live in `prompts/` in the repository and are bundled.
 * A file of the same name in `~/.quartermaster/prompts/` replaces one for the
 * user, and one in the session folder's `.quartermaster/prompts/` replaces it
 * for that project. `APPEND_SYSTEM.md` in `~/.quartermaster/` and then in
 * `.quartermaster/` is added to the end of the system prompt.
 *
 * `SYSTEM.md` (and each `APPEND_SYSTEM.md`) may use placeholders for facts
 * about the session; `{{instructions}}` is the `AGENTS.md` files and
 * `{{skills}}` the skills the model may use (skills.ts). A session's
 * texts are resolved once, when it starts (`sessionPrompts`), and their
 * sources written into its `session_start`.
 */

/** Every built-in prompt file, by name. A tool's description is `tools/<tool name>.md`. */
export const BUILTIN_PROMPTS: Readonly<Record<string, string>> = {
  "SYSTEM.md": builtinSystem,
  "PERSONA.md": builtinPersona,
  "SKILLS-HEADING.md": builtinSkillsHeading,
  "SKILLS-HEADING-NAMES.md": builtinSkillsHeadingNames,
  "ALWAYS-ON-HEADING.md": builtinAlwaysOnHeading,
  "HANDOFF.md": builtinHandoff,
  "HANDOFF-RULES.md": builtinHandoffRules,
  // The retrospective's instruction (ticket 10), resolved by the built-in retro extension when a session starts.
  "RETRO.md": builtinRetro,
  "tools/read.md": builtinRead,
  "tools/write.md": builtinWrite,
  "tools/edit.md": builtinEdit,
  "tools/shell.md": builtinShell,
  "tools/grep.md": builtinGrep,
  "tools/find.md": builtinFind,
  "tools/ls.md": builtinLs,
  "tools/job.md": builtinJob,
  "tools/result_search.md": builtinResultSearch,
  "tools/memory_search.md": builtinMemorySearch,
  "tools/memory_get.md": builtinMemoryGet,
  "tools/tool_search.md": builtinToolSearch,
  "tools/use_tool.md": builtinUseTool,
  "tools/tasks.md": builtinTasks,
  "TASKS-REMINDER.md": builtinTasksReminder,
  "TASKS-HANDOFF.md": builtinTasksHandoff,
  "tools/delegate.md": builtinDelegate,
  // Resolved when a `delegate` call starts its workers; each worker's `started_from` records its source and hash.
  "WORKER.md": builtinWorker,
  "WORKER-COMPACT.md": compactWorker,
  "tools/definition.md": builtinDefinition,
  "tools/references.md": builtinReferences,
  "tools/diagnostics.md": builtinDiagnostics,
  "tools/rename.md": builtinRename,
  "tools/file.md": builtinFile,
  // `tools.interface: "short"`: a new session's built-in tools described by these instead (`toolPromptName`).
  "tools/short/read.md": shortRead,
  "tools/short/write.md": shortWrite,
  "tools/evidence/read.md": evidenceRead,
  "tools/evidence/edit.md": evidenceEdit,
  "tools/evidence/write.md": evidenceWrite,
  "tools/short/edit.md": shortEdit,
  "tools/short/shell.md": shortShell,
  "tools/short/grep.md": shortGrep,
  "tools/short/find.md": shortFind,
  "tools/short/ls.md": shortLs,
  "tools/short/job.md": shortJob,
  "tools/short/result_search.md": shortResultSearch,
  "tools/short/memory_search.md": shortMemorySearch,
  "tools/short/memory_get.md": shortMemoryGet,
  "tools/short/tool_search.md": shortToolSearch,
  "tools/short/use_tool.md": shortUseTool,
  "tools/short/delegate.md": shortDelegate,
  "tools/short/definition.md": shortDefinition,
  "tools/short/references.md": shortReferences,
  "tools/short/diagnostics.md": shortDiagnostics,
  "tools/short/rename.md": shortRename,
  "tools/stage_done.md": builtinStageDone,
  "tools/browser.md": builtinBrowser,
  "tools/web_search.md": builtinWebSearch,
};

/** The source recorded for a built-in text. */
export const BUILTIN = "builtin";

/** Which layer a text came from. */
export type PromptLayer = "builtin" | "user" | "project";

/** A resolved prompt file. */
export type PromptText = {
  /** The prompt's name, such as `SYSTEM.md` or `tools/read.md`. */
  name: string;
  /** Its text, with line endings as `\n` and trailing line breaks removed. */
  text: string;
  /** The file's absolute path, or `builtin`. */
  source: string;
  layer: PromptLayer;
};

/**
 * The name of a tool's description file: `tools/<name>.md`, or with `short` (`tools.interface: "short"`,
 * milestone 7B) `tools/short/<name>.md` where there is a built-in one; a tool without one keeps its own.
 */
export const toolPromptName = (tool: string, short = false) =>
  short && BUILTIN_PROMPTS[`tools/short/${tool}.md`] !== undefined ? `tools/short/${tool}.md` : `tools/${tool}.md`;

export function userPromptsDir(): string {
  return join(qmHome(), "prompts");
}

export function projectPromptsDir(cwd: string): string {
  return join(cwd, PROJECT_FOLDER, "prompts");
}

const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/**
 * A prompt file's text as the model gets it: a byte-order mark dropped, line
 * endings made `\n` (Windows editors write `\r\n`), trailing line breaks removed.
 */
export function normalizeText(text: string): string {
  return text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const readText = (path: string) => normalizeText(readFileSync(path, "utf8"));

/**
 * Resolve a prompt name to its text and source: the project's file
 * (`.quartermaster/prompts/<name>` in `cwd`), else the user's
 * (`~/.quartermaster/prompts/<name>`), else the built-in. Without `cwd` the
 * project layer is skipped. Reads the files afresh on every call. Throws for
 * a name with no built-in text.
 */
export function resolvePrompt(name: string, cwd?: string): PromptText {
  const builtin = BUILTIN_PROMPTS[name];
  if (builtin === undefined) throw new Error(`there is no built-in prompt file named ${name}`);
  const user = join(userPromptsDir(), name);
  if (cwd !== undefined) {
    const project = join(projectPromptsDir(cwd), name);
    // A session in the folder that holds the Quartermaster home reads the user's folder once, as the user's.
    if (!samePath(project, user) && isFile(project)) return { name, text: readText(project), source: project, layer: "project" };
  }
  if (isFile(user)) return { name, text: readText(user), source: user, layer: "user" };
  return { name, text: normalizeText(builtin), source: BUILTIN, layer: "builtin" };
}

/** The `APPEND_SYSTEM.md` files that exist, user then project, each read. */
export function appendSystemFiles(cwd: string): PromptText[] {
  const name = "APPEND_SYSTEM.md";
  const user = join(qmHome(), name);
  const project = join(cwd, PROJECT_FOLDER, name);
  const found: PromptText[] = [];
  if (isFile(user)) found.push({ name, text: readText(user), source: user, layer: "user" });
  if (!samePath(project, user) && isFile(project)) found.push({ name, text: readText(project), source: project, layer: "project" });
  return found;
}

// ------------------------------------------------------------ instructions

/** An instruction file put into the system prompt by `{{instructions}}`. */
export type InstructionFile = {
  /** Its absolute path. */
  path: string;
  text: string;
  /** Shared and Quartermaster instructions are user-level. */
  layer: "user" | "folder";
};

/** A folder's instruction file: `AGENTS.md`, else `CLAUDE.md`, else none. */
function instructionFileIn(folder: string): string | undefined {
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const path = join(folder, name);
    if (isFile(path)) return path;
  }
  return undefined;
}

/** One global instruction file, then ancestor folders from root to cwd. */
export function findInstructionFiles(cwd: string): InstructionFile[] {
  const files: InstructionFile[] = [];
  const add = (path: string | undefined, layer: InstructionFile["layer"]) => {
    if (!path || !isFile(path) || files.some((file) => samePath(file.path, path))) return;
    const text = readText(path).trim();
    if (text) files.push({ path, text, layer });
  };
  add(join(agentsHome(), "AGENTS.md"), "user");
  if (!files.length) add(join(dirname(copilotHome()), ".github", "AGENTS.md"), "user");
  if (!files.length) add(instructionFileIn(qmHome()), "user");
  const full = resolve(cwd);
  const { root } = parse(full);
  const folders = [root];
  for (const part of full.slice(root.length).split(sep).filter(Boolean)) folders.push(join(folders.at(-1)!, part));
  for (const folder of folders) add(instructionFileIn(folder), "folder");
  return files;
}

/** Keep explicit memory templates and sessions without automatic recall on the full index. */
export function pinsOnly(cwd: string, memory: { recall: boolean; recallCount: number }): boolean {
  return memory.recall && memory.recallCount > 0 && resolvePrompt("SYSTEM.md", cwd).layer === "builtin"
    && !appendSystemFiles(cwd).some(p => p.text.includes("{{memory}}"));
}

/** The text `{{instructions}}` stands for: each file headed by its path. */
export function instructionsText(files: InstructionFile[]): string {
  return files.map(instructionSection).join("\n\n");
}

const instructionSection = (file: InstructionFile) => `# Instructions from ${file.path}\n\n${file.text}`;

// ------------------------------------------------------------- environment

/** The facts about a session that `SYSTEM.md`'s placeholders stand for. */
export type Environment = {
  os: string;
  shell: string;
  cwd: string;
  /** The local date, `YYYY-MM-DD`. */
  date: string;
  /** The checked-out branch; empty outside a repository. */
  gitBranch: string;
};

/**
 * The git branch checked out in the repository holding `cwd`, read from
 * `.git/HEAD` (or the worktree's own HEAD when `.git` is a file), without
 * running git. Detached: `detached at <short hash>`. Empty outside a repository.
 */
export function gitBranchOf(cwd: string): string {
  try {
    for (let folder = resolve(cwd); ; folder = dirname(folder)) {
      const dotGit = join(folder, ".git");
      if (existsSync(dotGit)) {
        let gitDir = dotGit;
        if (isFile(dotGit)) {
          const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
          if (!pointer) return "";
          gitDir = resolve(folder, pointer[1]!.trim());
        }
        const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
        const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
        if (ref) return ref[1]!;
        return /^[0-9a-f]{7,}$/i.test(head) ? `detached at ${head.slice(0, 7)}` : "";
      }
      if (dirname(folder) === folder) return "";
    }
  } catch {
    return "";
  }
}

const localDate = (now: Date) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** `shell` is the shell's name as the model is told it: the shell choice's `label` ("PowerShell", "Git Bash"). */
export function environmentOf(cwd: string, shell: string, now = new Date()): Environment {
  return { os: `${version()} (${release()})`, shell, cwd, date: localDate(now), gitBranch: gitBranchOf(cwd) };
}

// ------------------------------------------------------------ placeholders

/** The placeholders `SYSTEM.md` and `APPEND_SYSTEM.md` may use. */
export const SYSTEM_PLACEHOLDERS = ["os", "shell", "cwd", "date", "gitBranch", "instructions", "skills", "memory"] as const;
/**
 * The placeholders a tool description (`tools/<name>.md`) may use: the
 * environment facts, without the instructions, and `{{catalogue}}`, what is
 * behind the lookup (lookup.ts `catalogueText`; `tools/tool_search.md` uses it).
 */
export const TOOL_PLACEHOLDERS = ["os", "shell", "cwd", "date", "gitBranch", "catalogue"] as const;
/** The placeholders `HANDOFF-RULES.md` may use. */
export const HANDOFF_RULES_PLACEHOLDERS = ["goal", "doneSoFar", "files"] as const;

const PLACEHOLDER = /\{\{([A-Za-z][A-Za-z0-9]*)\}\}/g;

/**
 * Fill `{{name}}` placeholders in one pass: a value is never searched for
 * placeholders itself. An unknown placeholder is left as written and passed
 * to `unknown`. A line that had placeholders, all known and all empty, is
 * left out, so `- Git branch: {{gitBranch}}` disappears outside a repository.
 */
export function fillPlaceholders(template: string, values: Readonly<Record<string, string>>, unknown?: (placeholder: string) => void): string {
  return renderPlaceholders(template, values, unknown);
}

function renderPlaceholders(
  template: string, values: Readonly<Record<string, string>>, unknown?: (placeholder: string) => void,
  substitution?: (name: string, offset: number) => void,
): string {
  const lines: string[] = [];
  let length = 0;
  // A line left out between two blank lines takes one of them with it, so no double gap is left.
  let gapOpen = false;
  for (const line of template.split("\n")) {
    if (gapOpen && line === "") {
      gapOpen = false;
      continue;
    }
    gapOpen = false;
    let known = 0;
    let empty = 0;
    let strangers = 0;
    let shift = 0;
    const substitutions: { name: string; offset: number }[] = [];
    const filled = line.replace(PLACEHOLDER, (whole, name: string, offset: number) => {
      if (!Object.hasOwn(values, name)) {
        strangers++;
        unknown?.(whole);
        return whole;
      }
      known++;
      if (values[name] === "") empty++;
      const value = values[name]!;
      if (value && substitution) substitutions.push({ name, offset: length + offset + shift });
      shift += value.length - whole.length;
      return value;
    });
    if (known > 0 && empty === known && strangers === 0) {
      gapOpen = lines.length > 0 && lines.at(-1) === "";
      continue;
    }
    for (const { name, offset } of substitutions) substitution?.(name, offset);
    lines.push(filled);
    length += filled.length + 1;
  }
  return lines.join("\n");
}

/** The placeholders in `text` that are not in `names`, each once. */
export function unknownPlaceholders(text: string, names: readonly string[]): string[] {
  const found = new Set<string>();
  fillPlaceholders(text, Object.fromEntries(names.map((name) => [name, "x"])), (placeholder) => found.add(placeholder));
  return [...found];
}

const describeSource = (prompt: PromptText) => (prompt.layer === "builtin" ? `the built-in ${prompt.name}` : `the prompt file ${prompt.source}`);
const spanSource = (prompt: PromptText) => prompt.layer === "builtin" ? `${prompt.name}: builtin` : prompt.source;

function placeholderNotice(prompt: PromptText, names: readonly string[]): string | undefined {
  const strangers = unknownPlaceholders(prompt.text, names);
  if (strangers.length === 0) return undefined;
  return (
    `warning: ${describeSource(prompt)} has ${strangers.length === 1 ? "a placeholder" : "placeholders"} Quartermaster does not know, ` +
    `left as written: ${strangers.join(", ")}`
  );
}

// ---------------------------------------------------------------- session

/** Everything a session reads from prompt files, resolved once at its start. */
export type SessionPrompts = {
  skillLayout: SkillLayout;
  renderSystem(skills: readonly Skill[]): { systemPrompt: string; systemSpans: SystemSpan[] };
  compactHints: boolean;
  systemPrompt: string;
  systemSpans: SystemSpan[];
  system: PromptText;
  persona?: PromptText;
  skillsHeading?: PromptText;
  /** The heading over the always-on skills' bodies, when any were loaded. */
  alwaysOnHeading?: PromptText;
  /** The skills whose bodies the system prompt holds (`skills.alwaysOn`, issue #101), in order. */
  alwaysOn: Skill[];
  appendSystem: PromptText[];
  instructions: InstructionFile[];
  skills: Skill[];
  environment: Environment;
  tools: Record<string, PromptText>;
  toolDescriptions: Record<string, string>;
  handoff: PromptText;
  handoffRules: PromptText;
  sources: Record<string, string>;
  projectFiles: string[];
  notices: string[];
};

export type SessionPromptOptions = {
  cwd: string;
  shell: string;
  tools: readonly string[];
  skills?: FoundSkills;
  /** Skills whose bodies go into the system prompt, chosen by `alwaysOnSkills` (issue #101). */
  alwaysOn?: readonly Skill[];
  /** A worker's agent instructions: in the persona's place, or after a custom SYSTEM.md, which has none. */
  agent?: PromptText;
  /** `skills.catalogue`: `names` advertises skills without their paths. */
  skillCatalogue?: "paths" | "names";
  catalogue?: string;
  now?: Date;
  memory?: string;
  shortDescriptions?: boolean;
  evidence?: boolean;
  /** Visible schemas only, before compact annotations. */
  codexPrefixTools?: readonly { name: string; parameters: unknown }[];
};

/** Resolve a fresh session or preview. Skill refresh reuses the captured templates. */
export function sessionPrompts(options: SessionPromptOptions): SessionPrompts {
  const { cwd } = options;
  const system = resolvePrompt("SYSTEM.md", cwd);
  const handoff = resolvePrompt("HANDOFF.md", cwd);
  const handoffRules = resolvePrompt("HANDOFF-RULES.md", cwd);
  const appends = appendSystemFiles(cwd);
  const builtin = system.layer === "builtin";
  const persona = options.agent ?? (builtin ? resolvePrompt("PERSONA.md", cwd) : undefined);
  const instructionFiles = findInstructionFiles(cwd);
  const environment = environmentOf(cwd, options.shell, options.now);
  const found = options.skills ?? discoverSkills(cwd);

  const memory = options.memory ?? "";
  const compact = !!options.evidence && !!options.codexPrefixTools;
  // Only the catalogue changes. Keep the original templates, environment, instructions and memory.
  // Only the built-in prompt carries the heading that says how to read `skill:<name>`; a custom SYSTEM.md
  // keeps each skill's path, so the model can still find it.
  // A SKILLS-HEADING.md of the user's own is kept, with paths, unless they also wrote the names heading.
  const ownHeading = builtin && options.skillCatalogue === "names"
    && resolvePrompt("SKILLS-HEADING.md", cwd).layer !== "builtin" && resolvePrompt("SKILLS-HEADING-NAMES.md", cwd).layer === "builtin";
  const byName = builtin && options.skillCatalogue === "names" && !ownHeading;
  const heading = builtin ? resolvePrompt(byName ? "SKILLS-HEADING-NAMES.md" : "SKILLS-HEADING.md", cwd) : undefined;
  const sharePaths = compact && heading?.layer === "builtin" && !byName;
  // Always-on skills (issue #101): their bodies, fixed at the start, before the catalogue, so a skill refresh
  // (which changes only the catalogue) leaves the prompt's prefix through them as it was.
  const alwaysOn = [...(options.alwaysOn ?? [])];
  const alwaysOnHeading = alwaysOn.length > 0 ? resolvePrompt("ALWAYS-ON-HEADING.md", cwd) : undefined;
  // `tail` closes the last body with a line break, so the next part's own break leaves a blank line.
  const addAlwaysOn = (add: (text: string, kind: SystemSpan["kind"], source: string) => void, lead: string, tail = "") => {
    if (!alwaysOnHeading) return;
    add(lead + alwaysOnHeading.text.trimEnd(), "always_on_heading", spanSource(alwaysOnHeading));
    for (const [i, skill] of alwaysOn.entries()) {
      add(`\n## ${skill.name} (${skill.path})\n${skill.body}${i === alwaysOn.length - 1 ? tail : ""}`, "always_on_skill", skill.path);
    }
  };
  const renderCatalogue = (skills: string) => {
    const skillsHeading = skills ? heading : undefined;
    const values = { ...environment, instructions: instructionsText(instructionFiles), skills, memory };
    const builder = promptBuilder();
    const { add } = builder;
    const memorySource = "Memory index";
    const skillsSource = "Discovered skills";

    if (builtin) {
      const addLine = (text: string, kind: SystemSpan["kind"], source: string, gap = "\n") => {
        if (text) add((builder.systemPrompt ? gap : "") + text, kind, source);
      };
      // The role, rules and environment lead; the persona after them only sets tone and style.
      const template = environment.gitBranch ? system.text : system.text.replace(" (branch: {{gitBranch}})", "");
      addLine(fillPlaceholders(template, environment), "base_instructions", spanSource(system));
      if (persona) addLine(persona.text.trimEnd(), "persona", spanSource(persona), "\n\n");
      addAlwaysOn(add, builder.systemPrompt ? "\n\n" : "", "\n");
      if (skillsHeading) {
        const heading = skillsHeading.text;
        if (heading.trim()) {
          addLine(heading, "skills_heading", spanSource(skillsHeading));
          add(skills, "skills_catalogue", skillsSource);
        } else {
          addLine(skills.slice(1), "skills_catalogue", skillsSource);
        }
      }
      // Only abbreviate a single local heading. Retain the full path in its span.
      for (const [i, file] of instructionFiles.entries()) {
        const local = instructionFiles.length === 1 && file.layer === "folder" && dirname(file.path) === resolve(cwd);
        addLine(local ? relative(cwd, file.path) + "\n" + file.text : instructionSection(file), "instruction_file", file.path, i ? "\n\n" : "\n");
      }
      addLine(memory.trimEnd(), "startup_memory", memorySource);
      // As before, trim the complete built-in portion before joining an append.
      builder.trimEnd();
    }

    // Preserve custom inline, repeated and omitted placeholders, recording
    // each actual substitution rather than searching the finished text.
    const render = (prompt: PromptText) => {
      const source = spanSource(prompt);
      const spans: SystemSpan[] = [];
      const track = (start: number, text: string, kind: SystemSpan["kind"], source: string) => {
        spans.push({ start, end: start + text.length, kind, source });
      };
      const text = renderPlaceholders(prompt.text, values, undefined, (name, offset) => {
        if (name === "skills") track(offset, skills, "skills_catalogue", skillsSource);
        if (name === "memory") track(offset, memory, "startup_memory", memorySource);
        if (name === "instructions") for (const file of instructionFiles) {
          const section = instructionSection(file);
          track(offset, section, "instruction_file", file.path);
          offset += section.length + 2;
        }
      }).trimEnd();
      if (!text) return false;
      let separator = builder.systemPrompt ? "\n\n" : "";
      let end = 0;
      for (const span of spans) {
        if (span.start >= text.length) break;
        add(separator + text.slice(end, span.start), "base_instructions", source);
        separator = "";
        end = Math.min(span.end, text.length);
        add(text.slice(span.start, end), span.kind, span.source);
      }
      add(separator + text.slice(end), "base_instructions", source);
      return true;
    };
    if (!builtin) {
      render(system);
      if (persona) add((builder.systemPrompt ? "\n\n" : "") + persona.text.trimEnd(), "persona", spanSource(persona));
    }
    const appendSystem = appends.filter(render);
    // A custom SYSTEM.md has no place for them, so they follow everything else.
    if (!builtin) addAlwaysOn(add, builder.systemPrompt ? "\n\n" : "");
    return { ...builder.result(), appendSystem, skillsHeading };
  };
  const catalogueOptions = { loaded: alwaysOn.map((skill) => skill.path), names: byName };
  const renderSystem = (available: readonly Skill[]) => renderCatalogue(skillsText(available, sharePaths, catalogueOptions));
  const { systemPrompt, systemSpans, appendSystem, skillsHeading } = renderSystem(found.skills);
  const skillLayout = captureSkillLayout(systemPrompt, renderCatalogue, sharePaths, catalogueOptions);
  const hasSpan = (kind: SystemSpan["kind"]) => systemSpans.some(span => span.kind === kind);
  const appliedPersona = hasSpan("persona") ? persona : undefined;
  const appliedSkillsHeading = hasSpan("skills_heading") ? skillsHeading : undefined;
  const instructions = hasSpan("instruction_file") ? instructionFiles : [];
  // Small Codex sessions lost their early cache hits when both help and field
  // hints were shortened. Keep useful guidance instead of padding or changing
  // definitions mid-session. This is a local heuristic, not a provider limit.
  const keepHints = !!options.evidence && !!options.codexPrefixTools &&
    systemPrompt.length + JSON.stringify(options.codexPrefixTools.map(({ name, parameters }) => ({ name, parameters }))).length < 7000;
  const tools = Object.fromEntries(options.tools.map((tool) => {
    const prompt = resolvePrompt(toolPromptName(tool, options.shortDescriptions), cwd);
    if (options.evidence && !options.shortDescriptions && prompt.layer === "builtin" &&
      ["read", "write", "edit", "shell", "job", "ls", "find", "grep", "memory_search", "memory_get", "tool_search", "use_tool"].includes(tool)) {
      if (keepHints && (tool === "memory_search" || tool === "shell")) return [tool, prompt] as const;
      if (["read", "edit", "write"].includes(tool)) {
        if (!options.tools.includes("read")) return [tool, prompt] as const;
        return [tool, resolvePrompt(`tools/evidence/${tool}.md`, cwd)] as const;
      }
      const name = toolPromptName(tool, true);
      if (name !== prompt.name) return [tool, resolvePrompt(name, cwd)] as const;
    }
    return [tool, prompt] as const;
  }));
  const toolDescriptions = Object.fromEntries(
    Object.entries(tools).map(([tool, prompt]) => [tool, fillPlaceholders(prompt.text, { ...environment, catalogue: options.catalogue ?? "" }).trimEnd()]),
  );

  const used = [system, ...(appliedPersona ? [appliedPersona] : []), ...(appliedSkillsHeading ? [appliedSkillsHeading] : []), ...(alwaysOnHeading ? [alwaysOnHeading] : []), handoff, handoffRules, ...Object.values(tools)];
  const sources = Object.fromEntries(used.map((prompt) => [prompt.name, prompt.source]));
  const projectFiles = [
    ...used.filter((prompt) => prompt.layer === "project").map((prompt) => projectFileName("prompts", ...prompt.name.split("/"))),
    ...appendSystem.filter((prompt) => prompt.layer === "project").map(() => projectFileName("APPEND_SYSTEM.md")),
    // The project's skills reach the system prompt too: listed, as every project file is (ADR-0012).
    ...found.skills.filter((skill) => skill.layer === "project").map((skill) => relative(cwd, skill.path).split(sep).join("/")),
  ];
  const notices = [
    ...[system, ...appends].map((prompt) => placeholderNotice(prompt, SYSTEM_PLACEHOLDERS)),
    placeholderNotice(handoffRules, HANDOFF_RULES_PLACEHOLDERS),
    ...Object.values(tools).map((prompt) => placeholderNotice(prompt, TOOL_PLACEHOLDERS)),
    ...found.notices,
    ownHeading ? "skills.catalogue \"names\" kept your SKILLS-HEADING.md, with paths: write a SKILLS-HEADING-NAMES.md to list skills by name." : undefined,
  ].filter((notice): notice is string => notice !== undefined);

  return { renderSystem, skillLayout, compactHints: !!options.evidence && !keepHints, systemPrompt, systemSpans, system, ...(appliedPersona ? { persona: appliedPersona } : {}), ...(appliedSkillsHeading ? { skillsHeading: appliedSkillsHeading } : {}), ...(alwaysOnHeading ? { alwaysOnHeading } : {}), alwaysOn, appendSystem, instructions, skills: found.skills, environment, tools, toolDescriptions, handoff, handoffRules, sources, projectFiles, notices };
}
