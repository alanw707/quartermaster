import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../requests.ts";
import { PROJECT_FOLDER } from "../settings.ts";
import { parseFrontmatter } from "../skills.ts";

/**
 * Workflow files (milestone thirteen, ticket 03; GLOSSARY: Workflow, Stage, Gate):
 * `.quartermaster/workflows/<name>.md` in the session's folder, run with
 * `/workflow <name>`. A workflow is stages in order; each has instructions, the
 * checks (milestone nine) that must pass before it is done, and, optionally, a
 * gate: the developer's approval before the next stage starts. A skill may be a
 * stage's instructions; nothing the model or a skill does passes a gate.
 *
 *   ---
 *   description: Spec, build and review a feature
 *   ---
 *
 *   Anything here is sent before the first stage's instructions.
 *
 *   ## spec
 *   gate: approval
 *
 *   Write the spec in docs/spec.md. Ask before you guess.
 *
 *   ## build
 *   checks: typecheck, tests
 *   skill: tdd
 *
 *   Build what the spec says.
 *
 * Each `## <name>` heading starts a stage. Lines right under it of the form
 * `checks:`, `gate:` or `skill:` are its settings; the rest is its instructions.
 * `checks:` names checks from the project's config, comma-separated, or `all`
 * (every configured check); left out, none. `gate:` is `approval` (or `yes`,
 * `true`) for a gate after the stage; `none` (`no`, `false`) or left out, none.
 * `skill:` names a skill whose body comes before the stage's own instructions.
 * Pure but for the reading of the folder.
 */

/** A stage as its workflow file gives it. */
export type Stage = {
  /** Its heading, trimmed: how the record, the gate prompt and the model name it. */
  name: string;
  /** The text under its heading after its settings, trimmed; may be empty when it names a skill. */
  instructions: string;
  /** The checks that must pass before it is done: names from `checks`, or `all` of them. */
  checks: string[] | "all";
  /** Whether the developer must approve it before the next stage starts. */
  gate: boolean;
  /** A skill whose body is the start of its instructions. */
  skill?: string;
};

/** A workflow read from its file. */
export type Workflow = {
  /** The file's name without `.md`; typed as `/workflow <name>`. */
  name: string;
  description: string;
  /** Text before the first stage, sent with the first stage's instructions. */
  preamble: string;
  stages: Stage[];
  /** The file's absolute path. */
  source: string;
  /** The SHA-256 of the file as read, `sha256:<hex>`. */
  hash: string;
};

/** The workflows folder of a session's folder. */
export function workflowsFolder(cwd: string): string {
  return join(cwd, PROJECT_FOLDER, "workflows");
}

/** A workflow's name: lowercase letters, digits and hyphens, as a skill's. */
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GATE_ON = new Set(["approval", "approve", "yes", "true", "developer"]);
const GATE_OFF = new Set(["none", "no", "false", ""]);
const SETTING = /^(checks|gate|skill):\s*(.*)$/i;

/**
 * A workflow file's text read as a workflow, or why it cannot be used. `name`
 * is the file's name without `.md`, `source` its path.
 */
export function parseWorkflow(text: string, name: string, source: string): Workflow | string {
  if (!NAME.test(name)) return `its name "${name}" is not lowercase letters, digits and hyphens`;
  const { fields, body } = parseFrontmatter(text);
  const preamble: string[] = [];
  const sections: { name: string; lines: string[] }[] = [];
  for (const line of body.split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) sections.push({ name: heading[1]!.trim(), lines: [] });
    else if (sections.length > 0) sections.at(-1)!.lines.push(line);
    else preamble.push(line);
  }
  if (sections.length === 0) return 'it has no stages: give each one a "## <name>" heading';
  const stages: Stage[] = [];
  for (const section of sections) {
    if (stages.some((stage) => stage.name === section.name)) return `it has two stages named "${section.name}"`;
    const stage = readStage(section.name, section.lines);
    if (typeof stage === "string") return `its stage "${section.name}" ${stage}`;
    stages.push(stage);
  }
  return { name, description: fields.description ?? "", preamble: preamble.join("\n").trim(), stages, source, hash: sha256(text) };
}

/** A stage from the lines under its heading: its settings first, then its instructions. */
function readStage(name: string, lines: string[]): Stage | string {
  let at = 0;
  while (at < lines.length && lines[at]!.trim() === "") at++;
  let checks: Stage["checks"] = [];
  let gate = false;
  let skill: string | undefined;
  for (; at < lines.length; at++) {
    const setting = SETTING.exec(lines[at]!.trim());
    if (!setting) break;
    const key = setting[1]!.toLowerCase();
    const value = setting[2]!.trim();
    if (key === "checks") {
      const lower = value.toLowerCase();
      checks = lower === "all" ? "all" : lower === "none" ? [] : value.split(",").map((part) => part.trim()).filter(Boolean);
    } else if (key === "gate") {
      if (GATE_ON.has(value.toLowerCase())) gate = true;
      else if (GATE_OFF.has(value.toLowerCase())) gate = false;
      else return `has a gate "${value}": write "gate: approval" or leave it out`;
    } else if (value) skill = value;
  }
  const instructions = lines.slice(at).join("\n").trim();
  if (!instructions && !skill) return "has no instructions";
  return { name, instructions, checks, gate, ...(skill ? { skill } : {}) };
}

/** What was found in a folder's workflows, and a warning line for each file skipped. */
export type FoundWorkflows = { workflows: Workflow[]; notices: string[] };

/** Every workflow in a session's folder, in name order, as the files stand now. */
export function discoverWorkflows(cwd: string): FoundWorkflows {
  const folder = workflowsFolder(cwd);
  let names: string[];
  try {
    names = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return { workflows: [], notices: [] };
  }
  const workflows: Workflow[] = [];
  const notices: string[] = [];
  for (const file of names) {
    const path = join(folder, file);
    let read: Workflow | string;
    try {
      read = parseWorkflow(readFileSync(path, "utf8"), file.slice(0, -3), path);
    } catch (error) {
      read = `it could not be read (${(error as Error).message})`;
    }
    if (typeof read === "string") notices.push(`warning: the workflow ${path} is skipped: ${read}`);
    else workflows.push(read);
  }
  return { workflows, notices };
}
