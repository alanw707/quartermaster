import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import explorer from "../../agents/explorer.md" with { type: "text" };
import researcher from "../../agents/researcher.md" with { type: "text" };
import architect from "../../agents/architect.md" with { type: "text" };
import developer from "../../agents/developer.md" with { type: "text" };
import debuggerProfile from "../../agents/debugger.md" with { type: "text" };
import tester from "../../agents/tester.md" with { type: "text" };
import editor from "../../agents/editor.md" with { type: "text" };
import reviewerBase from "../../agents/reviewer-base.md" with { type: "text" };
import codeReviewer from "../../agents/code-reviewer.md" with { type: "text" };
import securityReviewer from "../../agents/security-reviewer.md" with { type: "text" };
import performanceReviewer from "../../agents/performance-reviewer.md" with { type: "text" };
import { parseModelSpec } from "../model-roles.ts";
import { qmHome } from "../paths.ts";
import { sha256 } from "../requests.ts";
import { isThinkingSetting, PROJECT_FOLDER, type ThinkingSetting } from "../settings.ts";
import { parseFrontmatter } from "../skills.ts";
import type { Access } from "../workers/jobs.ts";

/**
 * Agent profiles: a Markdown file that says what a worker is for. Settings in
 * the frontmatter, instructions below. A name is taken from the first place
 * that has it: the project, the user, an extension, then Quartermaster.
 */

/** Lowest first: `extends` looks only in a file's own place and those before it here. */
export const AGENT_LAYERS = ["builtin", "extension", "user", "project"] as const;
export type AgentLayer = (typeof AGENT_LAYERS)[number];

import { STRENGTHS, type Strength } from "./strengths.ts";
export { STRENGTHS, type Strength };

/** One profile file as found, before it is checked. */
export type AgentFile = { name: string; layer: AgentLayer; source: string; text: string };

export type AgentProfile = {
  name: string;
  layer: AgentLayer;
  /** The file's path, `builtin`, or `extension <name>`. */
  source: string;
  /** Of the files it is built from. */
  hash: string;
  description: string;
  instructions: string;
  access: Access;
  strength: Strength;
  model?: string;
  /** The layer of the file that pinned `model`: a project's pin is not trusted with another provider. */
  modelLayer?: AgentLayer;
  effort?: ThinkingSetting;
  tools?: string[];
  skills?: string[];
  loadSkills: string[];
  timeLimitMinutes?: number;
  tokenLimit?: number;
  /** It took the place of a built-in of the same name. */
  replaces: boolean;
  /** Library routes have their own bound and must retain routing descriptions. */
  botRoute?: boolean;
};

export type Agents = { agents: AgentProfile[]; notices: string[]; projectFiles: string[] };

const BUILTIN: AgentFile[] = Object.entries({
  "explorer": explorer,
  "researcher": researcher,
  "architect": architect,
  "developer": developer,
  "debugger": debuggerProfile,
  "tester": tester,
  "editor": editor,
  "reviewer-base": reviewerBase,
  "code-reviewer": codeReviewer,
  "security-reviewer": securityReviewer,
  "performance-reviewer": performanceReviewer,
}).map(([name, text]) => ({ name, layer: "builtin", source: "builtin", text }));
/** A profile is a page of instructions; anything far larger is not one. */
const MAX_BYTES = 64_000;
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const KEYS = ["description", "extends", "tools", "access", "strength", "model", "effort", "skills", "loadSkills", "timeLimitMinutes", "tokenLimit"];

function folderFiles(folder: string, layer: AgentLayer, notices: string[]): AgentFile[] {
  if (!existsSync(folder)) return [];
  try {
    return readdirSync(folder).filter((file) => file.endsWith(".md")).sort().flatMap((file) => {
      const source = join(folder, file);
      try {
        // A repository's link could name a device or a pipe, which a plain read would never finish.
        const found = statSync(source);
        if (!found.isFile() || found.size > MAX_BYTES) throw new Error(`it is not a file of at most ${MAX_BYTES} bytes`);
        return [{ name: file.slice(0, -3), layer, source, text: readFileSync(source, "utf8") }];
      } catch (error) {
        notices.push(`warning: agent ${source} cannot be read: ${(error as Error).message}`);
        return [];
      }
    });
  } catch (error) {
    notices.push(`warning: agents in ${folder} cannot be read: ${(error as Error).message}`);
    return [];
  }
}

const list = (value: string) => value.replace(/^\[|\]$/g, "").split(",").map((item) => item.trim()).filter(Boolean);

/** One file's settings, checked; throws what is wrong in words. */
function read(file: AgentFile) {
  const { fields, body } = parseFrontmatter(file.text);
  const given = (key: string) => (fields[key]?.trim() ? fields[key]!.trim() : undefined);
  const unknown = Object.keys(fields).find((key) => !KEYS.includes(key));
  if (unknown) throw new Error(`"${unknown}" is not a setting (${KEYS.join(", ")})`);
  const one = <T extends string>(key: string, allowed: readonly T[]): T | undefined => {
    const value = given(key);
    if (value !== undefined && !(allowed as readonly string[]).includes(value)) throw new Error(`${key} is "${value}", not ${allowed.join(" or ")}`);
    return value as T | undefined;
  };
  const above0 = (key: string) => {
    const value = given(key);
    if (value === undefined) return undefined;
    if (!(Number(value) > 0) || !Number.isFinite(Number(value))) throw new Error(`${key} must be a number above 0`);
    return Number(value);
  };
  const model = given("model");
  if (model) {
    const parsed = parseModelSpec(model);
    if ("problem" in parsed) throw new Error(`model ${parsed.problem}`);
  }
  const effort = given("effort");
  if (effort !== undefined && !isThinkingSetting(effort)) throw new Error(`effort is "${effort}", which is not a thinking level`);
  const tools = given("tools"), skills = given("skills"), tokenLimit = above0("tokenLimit");
  if (tokenLimit !== undefined && tokenLimit < 1) throw new Error("tokenLimit must be at least 1");
  return {
    extends: given("extends"),
    body,
    fields: {
      description: given("description"),
      access: one("access", ["read", "write"] as const),
      strength: one("strength", STRENGTHS),
      model,
      effort: effort as ThinkingSetting | undefined,
      tools: tools === undefined ? undefined : list(tools),
      skills: skills === undefined ? undefined : list(skills),
      loadSkills: given("loadSkills") ? list(given("loadSkills")!) : undefined,
      timeLimitMinutes: above0("timeLimitMinutes"),
      tokenLimit: tokenLimit === undefined ? undefined : Math.floor(tokenLimit),
    },
  };
}

// An unrestricted base has no finite catalogue (extension tools can arrive late).
function selection(kind: "tools" | "skills", changes?: string[], base?: string[]): string[] | undefined {
  if (!changes) return base;
  const signed = changes.some(name => /^[+-]/.test(name));
  if (signed && !changes.every(name => /^[+-].+/.test(name))) throw new Error(kind + " mixes plain names and +/- changes");
  if (!signed) {
    if (changes.length === 1 && changes[0] === "all") return undefined;
    if (kind === "skills" && changes.length === 1 && changes[0] === "none") return [];
    if (changes.includes("all") || changes.includes("none")) throw new Error("invalid " + kind + " selection");
    return [...new Set(changes)];
  }
  const excluded = !base || base.includes("all");
  const result = new Set(base ?? ["all"]);
  for (const change of changes) {
    const name = change.slice(1);
    if (name === "all" || name === "none") throw new Error("invalid " + kind + " change");
    // Read-only web access needs an explicit opt-in even on an open tool set.
    if (excluded && kind === "tools" && name === "web_search") {
      if (change[0] === "+") result.add(name);
      else result.delete(name);
    }
    const key = excluded ? "-" + name : name;
    if ((change[0] === "+") !== excluded) result.add(key);
    else result.delete(key);
  }
  return [...result];
}

const defined = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Every name's winning file, with what it extends. A file that cannot be used leaves its agent out, with a notice. */
export function resolveAgents(files: readonly AgentFile[]): { agents: AgentProfile[]; notices: string[] } {
  const notices: string[] = [];
  // Project extensions have extension precedence, but retain project trust restrictions.
  const rank = (file: AgentFile) => AGENT_LAYERS.indexOf(file.source.startsWith("extension ") ? "extension" : file.layer);
  const find = (name: string, parent?: AgentFile) => {
    const ceiling = parent ? rank(parent) - (parent.name === name ? 1 : 0) : AGENT_LAYERS.length;
    let best: AgentFile | undefined;
    for (const file of files) {
      if (file.name !== name || rank(file) > ceiling) continue;
      if (parent && parent.layer !== "project" && file.layer === "project") continue;
      if (!best || rank(file) >= rank(best)) best = file;
    }
    return best;
  };

  const build = (file: AgentFile, seen: Set<AgentFile>): AgentProfile => {
    if (seen.has(file)) throw new Error("extends comes back to itself");
    seen.add(file);
    const own = read(file);
    let base: AgentProfile | undefined;
    if (own.extends !== undefined) {
      // Its own name means the one it replaces.
      const found = find(own.extends, file);
      if (!found) throw new Error(`extends "${own.extends}", which is not here or below it`);
      base = build(found, seen);
    }
    const set = defined(own.fields);
    const description = own.fields.description ?? base?.description;
    if (!description) throw new Error("has no description");
    const instructions = [base?.instructions, own.body].filter(Boolean).join("\n\n");
    return {
      access: "read",
      strength: "standard",
      loadSkills: [],
      ...base,
      ...set,
      tools: selection("tools", own.fields.tools, base?.tools),
      skills: selection("skills", own.fields.skills, base?.skills),
      ...(own.fields.model ? { modelLayer: file.layer } : {}),
      name: file.name,
      layer: file.layer,
      source: file.source,
      hash: sha256(`${base?.hash ?? ""}\n${file.text}`),
      description,
      instructions,
      replaces: file.layer !== "builtin" && files.some((other) => other.name === file.name && other.layer === "builtin"),
    };
  };

  const agents: AgentProfile[] = [];
  for (const name of [...new Set(files.map((file) => file.name))]) {
    const file = find(name)!;
    if (!NAME.test(name)) {
      notices.push(`warning: agent ${file.source} is left out: its name must be lowercase letters, digits and "-", at most 40`);
      continue;
    }
    try {
      agents.push(build(file, new Set()));
    } catch (error) {
      notices.push(`warning: agent ${name} is left out: ${file.source}: ${(error as Error).message}`);
    }
  }
  return { agents, notices };
}

/** Bot missions authorize the shipped profiles, not overrides with the same names. */
export function botAgents(names: readonly string[], off: readonly string[]): Agents {
  const { agents, notices } = resolveAgents(BUILTIN);
  return { agents: agents.filter(a => names.includes(a.name) && !off.includes(a.name)), notices, projectFiles: [] };
}

/**
 * The agents a session in `cwd` may delegate to. A project's agent may only
 * include skills the user already loads in every session.
 */
export function loadAgents(cwd: string, extensions: readonly AgentFile[] = [], alwaysOn: readonly string[] = [], off: readonly string[] = []): Agents {
  const notices: string[] = [];
  const user = join(qmHome(), "agents");
  const project = join(cwd, PROJECT_FOLDER, "agents");
  const files = [
    ...BUILTIN,
    ...extensions,
    ...folderFiles(user, "user", notices),
    // In `~`, the project's folder is the user's own; it counts once, as the user's.
    ...(project.toLowerCase() === user.toLowerCase() ? [] : folderFiles(project, "project", notices)),
  ];
  const resolved = resolveAgents(files);
  for (const agent of resolved.agents) {
    if (agent.layer !== "project") continue;
    const refused = agent.loadSkills.filter((skill) => !alwaysOn.includes(skill));
    if (refused.length === 0) continue;
    agent.loadSkills = agent.loadSkills.filter((skill) => alwaysOn.includes(skill));
    notices.push(`warning: project agent ${agent.name} names skills that are not loaded: ${refused.join(", ")}. A project's agent may only include skills in your skills.alwaysOn.`);
  }
  return {
    agents: resolved.agents.filter(a => a.name !== "reviewer-base" && !off.includes(a.name)),
    notices: [...notices, ...resolved.notices],
    // A project extension's agents are not files here: the extension itself is listed.
    projectFiles: files.filter((file) => file.layer === "project" && !file.source.startsWith("extension ")).map((file) => `${PROJECT_FOLDER}/agents/${file.name}.md`),
  };
}

export const leftOutNotice = (names: readonly string[]) => `warning: too many agents to list; the chief is not told of ${names.join(", ")}`;

/** How much a developer's own agents may add to the tool's definition, which every request pays for. */
const OWN_AGENTS_BUDGET = 1_000;

/** The names the chief chooses from, each with a few words; a replaced built-in says where its file is from. */
export function agentChoices(agents: readonly AgentProfile[]): { text: string; leftOut: string[] } {
  const short = (agent: AgentProfile) => !agent.botRoute && agent.description.length > 80 ? `${agent.description.slice(0, 79)}…` : agent.description;
  const name = (agent: AgentProfile) => `${agent.name}${agent.replaces ? ` [${agent.layer}]` : ""}`;
  const described = (agent: AgentProfile) => `${name(agent)} (${short(agent)})`;
  const builtins = agents.filter((agent) => agent.layer === "builtin" || agent.botRoute);
  const own = agents.filter((agent) => agent.layer !== "builtin" && !agent.botRoute);
  const fits = (parts: string[]) => {
    let remaining = OWN_AGENTS_BUDGET;
    for (const [i, part] of parts.entries()) {
      // The JSON string's two enclosing quotes account for the ", " separator.
      remaining -= JSON.stringify(part).length;
      if (remaining < 0) return i;
    }
    return parts.length;
  };
  // Give up descriptions before leaving out any names.
  let listed = own.map(described);
  let kept = fits(listed);
  if (kept < listed.length) {
    listed = own.map(name);
    kept = fits(listed);
  }
  return { text: [...builtins.map(described), ...listed.slice(0, kept)].join(", "), leftOut: own.slice(kept).map((agent) => agent.name) };
}
