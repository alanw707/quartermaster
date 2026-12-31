import { existsSync, readFileSync, statSync } from "node:fs";
import { release, version } from "node:os";
import { dirname, join, parse, resolve, sep } from "node:path";
import { agentsHome, copilotHome, qmHome } from "./paths.ts";
import { PROJECT_FOLDER } from "./settings.ts";
import { BUILTIN_PROMPTS } from "./builtin-prompts.ts";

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

export const instructionSection = (file: InstructionFile) => `# Instructions from ${file.path}\n\n${file.text}`;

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

export function renderPlaceholders(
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

export const describeSource = (prompt: PromptText) => (prompt.layer === "builtin" ? `the built-in ${prompt.name}` : `the prompt file ${prompt.source}`);
export const spanSource = (prompt: PromptText) => prompt.layer === "builtin" ? `${prompt.name}: builtin` : prompt.source;

export function placeholderNotice(prompt: PromptText, names: readonly string[]): string | undefined {
  const strangers = unknownPlaceholders(prompt.text, names);
  if (strangers.length === 0) return undefined;
  return (
    `warning: ${describeSource(prompt)} has ${strangers.length === 1 ? "a placeholder" : "placeholders"} Quartermaster does not know, ` +
    `left as written: ${strangers.join(", ")}`
  );
}
