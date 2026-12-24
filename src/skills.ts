import { readdirSync, readFileSync, realpathSync, statSync, type Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";
import { agentsHome, copilotHome, piHome, qmHome } from "./paths.ts";
import { sha256 } from "./requests.ts";
import { PROJECT_FOLDER } from "./settings.ts";

/**
 * Skills (milestone five, ticket 06; GLOSSARY: Skill): a folder holding
 * `SKILL.md` in the Agent Skills format, found when a session starts in the
 * supported project and user folders. The model sees each one's name, description and path in its
 * system prompt (`{{skills}}`) and reads the file itself when it needs it;
 * the developer runs one as a slash command, `/name args`, with Pi's
 * argument syntax. A skill only advises: it can do nothing the model could
 * not do without it.
 */

/** A skill found at session start. */
export type Skill = {
  /** Lowercase letters, digits and hyphens; typed as `/name`. */
  name: string;
  description: string;
  /** What follows the name as a command, shown in the composer's menu (`argument-hint`). */
  argumentHint?: string;
  /** `disable-model-invocation: true`: a command only, left out of `{{skills}}`. */
  commandOnly: boolean;
  /** The `SKILL.md` file's absolute path. */
  path: string;
  /** The skill's folder, which the `read` tool may read inside. */
  folder: string;
  layer: "project" | "user";
  /** The text after the frontmatter: what a command expands. */
  body: string;
  /** The SHA-256 of the file as read, `sha256:<hex>`. */
  hash: string;
};

/** What was found, and a warning line for each skill skipped. */
export type FoundSkills = { skills: Skill[]; notices: string[] };

/** A skills folder and its layer. */
export type SkillRoot = { path: string; layer: Skill["layer"] };

/**
 * Skills folders in clash-precedence order. Project folders come first; Copilot
 * and Pi's standard repository folders join Quartermaster's existing project
 * locations. Among user folders, Copilot is first, followed by Pi, Quartermaster
 * and the shared Agent Skills location. Mirrored roots are read only once.
 */
export function skillRoots(cwd: string): SkillRoot[] {
  return [
    { path: join(cwd, ".agents", "skills"), layer: "project" },
    { path: join(cwd, PROJECT_FOLDER, "skills"), layer: "project" },
    { path: join(cwd, ".github", "skills"), layer: "project" },
    { path: join(cwd, ".pi", "skills"), layer: "project" },
    { path: join(copilotHome(), "skills"), layer: "user" },
    { path: join(piHome(), "agent", "skills"), layer: "user" },
    { path: join(qmHome(), "skills"), layer: "user" },
    { path: join(agentsHome(), "skills"), layer: "user" },
  ];
}

export const SKILL_FILE = "SKILL.md";
const NAME_LIMIT = 64;
const DESCRIPTION_LIMIT = 1024;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** How deep below a skills folder a skill is looked for; also what stops a link that loops. */
const DEPTH_LIMIT = 8;

/** Paths compare without case on Windows only. */
const sameFolder = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Match a `read` target against a discovered skill, including mirrored/junctioned roots and Windows drive-letter casing. */
export function matchSkillRead(skills: readonly Skill[], path: string): Skill | undefined {
  const real = canonicalPath(path);
  return skills.find((skill) => !skill.commandOnly && (sameFolder(skill.path, path) || sameFolder(canonicalPath(skill.path), real)));
}

/**
 * Every skill for a session in `cwd`, as the files stand now. Each folder is
 * searched recursively for folders holding `SKILL.md`; a skill's own
 * subfolders are its files, never more skills. Within a folder, paths are
 * taken in order. On a name clash the first found wins; the other is warned
 * about and skipped unless it is a user default overridden by a project skill.
 * Invalid frontmatter is warned about; filesystem aliases are read once. A skill
 * named in `off` (`skills.off`, ticket 11) is left out, silently.
 */
export function discoverSkills(cwd: string, off: readonly string[] = []): FoundSkills {
  const skills: Skill[] = [];
  const notices: string[] = [];
  const seenRoots: string[] = [];
  const seenFiles = new Set<string>();
  for (const root of skillRoots(cwd)) {
    // User-level Agent Skills folders are often junctioned or symlinked to the
    // same shared directory. Resolve existing roots so each physical directory
    // is scanned once without producing dozens of false name-clash notices.
    let identity = root.path;
    try {
      identity = realpathSync(root.path);
    } catch {
      // Missing roots are ignored by skillFiles(). Keep their declared identity.
    }
    if (seenRoots.some((seen) => sameFolder(seen, identity))) continue;
    seenRoots.push(identity);
    for (const path of skillFiles(root.path)) {
      const real = canonicalPath(path);
      const fileIdentity = process.platform === "win32" ? real.toLowerCase() : real;
      if (seenFiles.has(fileIdentity)) continue;
      seenFiles.add(fileIdentity);
      const read = readSkill(path, root.layer);
      if (typeof read === "string") {
        notices.push(`warning: the skill ${path} is skipped: ${read}`);
        continue;
      }
      const winner = skills.find((skill) => skill.name === read.name);
      if (winner) {
        // Project skills intentionally override user defaults without changing either installation.
        if (winner.layer === "project" && read.layer === "user") continue;
        notices.push(`warning: the skill ${read.name} in ${path} is skipped: ${winner.path} has the same name`);
        continue;
      }
      skills.push(read);
    }
  }
  return { skills: skills.filter((skill) => !off.includes(skill.name)), notices };
}

/** The `SKILL.md` files below `root`, in path order. */
function skillFiles(root: string): string[] {
  const found: string[] = [];
  const visit = (folder: string, depth: number) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = join(folder, entry.name);
      if (!isFolder(entry, path)) continue;
      if (isFile(join(path, SKILL_FILE))) found.push(join(path, SKILL_FILE));
      else if (depth < DEPTH_LIMIT) visit(path, depth + 1);
    }
  };
  visit(root, 1);
  return found;
}

/** A folder, or a link (symlink or junction) to one: skills are often linked in from elsewhere. */
function isFolder(entry: Dirent, path: string): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A skill read from its `SKILL.md`, or why it cannot be used. */
function readSkill(path: string, layer: Skill["layer"]): Skill | string {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    return `it could not be read (${(error as Error).message})`;
  }
  const { fields, body } = parseFrontmatter(raw);
  const name = fields.name ?? "";
  const description = fields.description ?? "";
  if (!name) return "it has no name";
  if (name.length > NAME_LIMIT) return `its name is longer than ${NAME_LIMIT} characters`;
  if (!NAME.test(name)) return `its name "${name}" is not lowercase letters, digits and hyphens`;
  if (!description) return "it has no description";
  if (description.length > DESCRIPTION_LIMIT) return `its description is longer than ${DESCRIPTION_LIMIT} characters`;
  const hint = fields["argument-hint"];
  return {
    name,
    description,
    ...(hint ? { argumentHint: hint } : {}),
    commandOnly: fields["disable-model-invocation"]?.toLowerCase() === "true",
    path,
    folder: dirname(path),
    layer,
    body,
    hash: sha256(raw),
  };
}

// ------------------------------------------------------------ frontmatter

/**
 * A `SKILL.md`'s frontmatter and body. The frontmatter is the YAML between a
 * first line `---` and the next; only what skills use is understood: a
 * top-level `key: value` with a plain, quoted, folded (`>`) or literal (`|`)
 * value. A key holding a nested mapping (`metadata:`) is kept empty. The body
 * has its leading blank lines and trailing white space removed.
 */
export function parseFrontmatter(text: string): { fields: Record<string, string>; body: string } {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  const tidy = (body: string[]) => body.join("\n").replace(/^\n+/, "").replace(/\s+$/, "");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  if (end < 0) return { fields: {}, body: tidy(lines) };
  const fields: Record<string, string> = {};
  const header = lines.slice(1, end);
  const indented = (line: string | undefined) => line !== undefined && (line.trim() === "" || /^\s/.test(line));
  for (let i = 0; i < header.length; i++) {
    const match = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(header[i]!);
    if (!match) continue;
    const key = match[1]!;
    const raw = (match[2] ?? "").trim();
    // The lines that belong to this key: indented ones (and blank lines among them).
    const more: string[] = [];
    while (indented(header[i + 1])) more.push(header[++i]!);
    while (more.length && more.at(-1)!.trim() === "") more.pop();
    if (/^[>|][+-]?$/.test(raw)) {
      const indent = Math.min(...more.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
      const block = more.map((l) => l.slice(indent));
      fields[key] = raw.startsWith("|") ? block.join("\n") : fold(block);
    } else if (raw === "") {
      fields[key] = "";
    } else {
      fields[key] = scalar([raw, ...more.map((l) => l.trim())].filter(Boolean).join(" "));
    }
  }
  return { fields, body: tidy(lines.slice(end + 1)) };
}

/** A folded block: lines joined with spaces, a blank line kept as a line break. */
function fold(lines: string[]): string {
  return lines.reduce((text, line) => (line === "" ? `${text}\n` : text === "" || text.endsWith("\n") ? text + line : `${text} ${line}`), "");
}

/** A one-line value: unquoted, or with a ` #` comment taken off. */
function scalar(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return raw.slice(1, -1).replace(/\\(["\\nt])/g, (_, c: string) => ({ n: "\n", t: "\t" })[c as "n" | "t"] ?? c);
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  return raw.replace(/\s+#.*$/, "");
}

// ------------------------------------------------------------ the prompt

/**
 * The text `{{skills}}` stands for: a line break, then `- name: description
 * (path)` for each skill the model may use, each ending in a line break, so
 * it can follow its heading on the heading's line. Empty when there are none,
 * so the heading's line is left out.
 */
export function skillsText(
  skills: readonly Pick<Skill, "name" | "description" | "path" | "commandOnly">[],
  sharePaths = false,
  options: CatalogueOptions = {},
): string {
  // A skill whose body the system prompt already holds (always on) is never advertised as well; by path, so a
  // project skill of the same name a refresh finds later is still listed.
  const listed = skills.filter((skill) => !skill.commandOnly && !options.loaded?.includes(skill.path));
  if (listed.length === 0) return "";
  // Lean discovery (`skills.catalogue: "names"`): the name and a short trigger; `read` finds the file by name.
  if (options.names) return "\n" + listed.map((skill) => `- ${skill.name}: ${shortDescription(skill.description)}\n`).join("");
  // A folded or literal description keeps to its one line.
  const line = (skill: (typeof listed)[number]) => `- ${skill.name}: ${skill.description.replace(/\s*\n\s*/g, " ")} (${skill.path})\n`;
  if (!sharePaths) return "\n" + listed.map(line).join("");
  // Only factor consecutive paths that match the template exactly. Preserve
  // custom folder names, aliases, original order and all descriptions.
  const template = (skill: (typeof listed)[number]) => {
    const dir = dirname(skill.path);
    if (basename(dir) !== skill.name || join(dir, "SKILL.md") !== skill.path) return;
    return join(dirname(dir), "<name>", "SKILL.md");
  };
  let text = "\n";
  for (let i = 0; i < listed.length;) {
    const path = template(listed[i]!);
    let end = i + 1;
    while (path && end < listed.length && template(listed[end]!) === path) end++;
    const group = listed.slice(i, end);
    const full = group.map(line).join("");
    const compact = path && group.length > 1
      ? "Path for the next " + group.length + " skills: " + path + "\n" +
        group.map(skill => "- " + skill.name + ": " + skill.description.replace(/\s*\n\s*/g, " ") + "\n").join("")
      : full;
    text += compact.length < full.length ? compact : full;
    i = end;
  }
  return text;
}

/** How `{{skills}}` is written: `loaded`, paths left out because their bodies are in the prompt; `names`, without paths. */
export type CatalogueOptions = { loaded?: readonly string[]; names?: boolean };

/** Characters of a description the lean catalogue keeps. */
const SHORT_DESCRIPTION = 160;

/** A description on one line, cut at a word to `SHORT_DESCRIPTION` characters. */
function shortDescription(description: string): string {
  const line = description.replace(/\s+/g, " ").trim();
  if (line.length <= SHORT_DESCRIPTION) return line;
  const cut = line.slice(0, SHORT_DESCRIPTION);
  const space = cut.lastIndexOf(" ");
  return `${(space > SHORT_DESCRIPTION / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:]+$/, "")}…`;
}

// ------------------------------------------------------------ always on

/**
 * The skills `skills.alwaysOn` loads (issue #101), in the order it names them, each once. Only a
 * user skill the model may use is loaded: a name no folder has, one `skills.off` turns off, a
 * command-only skill, or one a project skill of the same name took the place of, is warned about and
 * left out, so a project can never put a body into the prompt by naming its skill like the user's.
 */
export function alwaysOnSkills<S extends Pick<Skill, "name" | "path" | "layer" | "commandOnly"> & { body?: string }>(
  skills: readonly S[],
  names: readonly string[],
  off: readonly string[] = [],
): { skills: S[]; notices: string[] } {
  const chosen: S[] = [];
  const notices: string[] = [];
  for (const name of new Set(names)) {
    const skill = skills.find((s) => s.name === name);
    const why = skill === undefined
      ? off.includes(name) ? "which skills.off turns off: it is not loaded" : "but no skill folder has it: it is not loaded"
      : skill.commandOnly ? `a command-only skill (${skill.path}): it is not loaded; run it as /${name}`
      : skill.layer !== "user" ? `but the project's skill ${skill.path} has that name: only your own skills load automatically, so it is not loaded`
      : undefined;
    if (why) notices.push(`warning: skills.alwaysOn names ${name}, ${why}`);
    else {
      chosen.push(skill!);
      // Loaded as written: a body that waits for arguments is never given any.
      if (skill!.body?.includes("$ARGUMENTS")) notices.push(`warning: skills.alwaysOn loads ${name}, whose body uses $ARGUMENTS: an always-on skill is given none, so it is loaded as written`);
    }
  }
  return { skills: chosen, notices };
}

/** The always-on skills a record's `session_start` lists, by name, path and folder; none for an older record. */
export function alwaysOnOf(events: readonly { type: string; [key: string]: unknown }[]): { name: string; path: string; folder: string }[] {
  const listed = events.find((event) => event.type === "session_start")?.alwaysOnSkills;
  if (!Array.isArray(listed)) return [];
  return listed
    .filter((skill): skill is { name: string; path: string } => typeof skill?.name === "string" && typeof skill?.path === "string")
    .map(({ name, path }) => ({ name, path, folder: dirname(path) }));
}

/** A skill as `session_start.alwaysOnSkills` records it: what its body was loaded from. */
export function recordedAlwaysOn(skill: Skill): { name: string; path: string; hash: string } {
  return { name: skill.name, path: skill.path, hash: skill.hash };
}

/**
 * A `read` path that names a skill rather than a file: `skill:<name>` for its `SKILL.md`, or
 * `skill:<name>/<file>` for a file beside it. The name is resolved against the session's skills
 * by the read tool, and the file read as any path inside the skill's folder is.
 */
export function readSkillName(path: string): { name: string; file: string } | undefined {
  const match = /^skill:([a-z0-9]+(?:-[a-z0-9]+)*)(?:[\\/](.+))?$/.exec(path);
  if (!match) return undefined;
  return { name: match[1]!, file: match[2] ?? SKILL_FILE };
}

/** A skill as `session_start.skills` records it. */
export function recordedSkill(skill: Skill): { name: string; path: string; hash: string; commandOnly?: true } {
  return { name: skill.name, path: skill.path, hash: skill.hash, ...(skill.commandOnly ? { commandOnly: true as const } : {}) };
}

// ------------------------------------------------------------ commands

/**
 * The built-in commands' names, in every client: `qm run`'s `/exit` and
 * `/handoff`, the composer's `/handoff` and `/end`. A skill of one of
 * these names is not a command anywhere, so a skill means the same in both.
 */
export const BUILTIN_COMMANDS: readonly string[] = ["handoff", "end", "exit", "verify", "workflow", "refresh-skills"];

/**
 * The skills that become commands, given the command names already taken
 * (built-in and extension commands, which win): a skill named like one of
 * them is not a command, with a warning.
 */
export function commandSkills<S extends Pick<Skill, "name" | "path">>(skills: readonly S[], taken: readonly string[]): { skills: S[]; notices: string[] } {
  const notices: string[] = [];
  const kept = skills.filter((skill) => {
    if (!taken.includes(skill.name)) return true;
    notices.push(`warning: the skill ${skill.name} (${skill.path}) is not a command: /${skill.name} is already one`);
    return false;
  });
  return { skills: kept, notices };
}

/** Added to the `user_message` of a skill run as a command: what the developer typed, and the skill's source and hash. */
export type SkillNote = { typed: string; skill: { name: string; source: string; hash: string } };

/** The `user_message` note for `/name args` typed as `typed`. */
export function skillNote(skill: Skill, typed: string): SkillNote {
  return { typed, skill: { name: skill.name, source: skill.path, hash: skill.hash } };
}

/**
 * The message a skill run with `args` sends: its body with the arguments
 * filled in, or, when the body has no placeholder, the body and then
 * `User request: <args>` (only when there are arguments).
 */
export function skillPrompt(skill: Pick<Skill, "body">, args: string): string {
  const { text, placeholders } = expandArguments(skill.body, args);
  const request = args.trim();
  return placeholders || !request ? text : `${text}\n\nUser request: ${request}`;
}

/**
 * Escape delimiters, not path separators: as on Windows, backslashes are literal
 * except just before a delimiter, where each pair is one backslash and an odd
 * one escapes it. An unclosed quote runs to the end.
 */
export function parseArguments(text: string): string[] {
  const args: string[] = [];
  let current = "";
  let started = false;
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote === "'") {
      if (c === "'") quote = undefined;
      else current += c;
    } else if (c === "\\") {
      let end = i;
      while (text[end] === "\\") end++;
      const next = text[end] ?? "";
      const run = end - i;
      const delimiter = next === '"' || (!quote && /[\s']/.test(next));
      current += "\\".repeat(delimiter ? Math.floor(run / 2) : run);
      if (delimiter && run % 2) current += text[end++];
      i = end - 1;
      started = true;
    } else if (quote === '"') {
      if (c === '"') quote = undefined;
      else current += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) args.push(current);
      current = "";
      started = false;
    } else {
      current += c;
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

/**
 * Pi's argument placeholders, filled in one pass (a value is never searched
 * for placeholders itself):
 *
 *   $1, $2, ${1}    the Nth argument; empty when there is none
 *   ${1:-default}   the Nth argument, or `default` when it is missing or empty
 *   $@, $ARGUMENTS  every argument, joined by spaces
 *   ${@:N}          the arguments from the Nth on
 *   ${@:N:L}        L arguments from the Nth
 *
 * `placeholders` says whether the body had any.
 */
export function expandArguments(body: string, argsText: string): { text: string; placeholders: boolean } {
  const args = parseArguments(argsText);
  const nth = (n: string) => args[Number(n) - 1] ?? "";
  let placeholders = false;
  const text = body.replace(
    /\$\{(\d+)(?::-([^}]*))?\}|\$\{@:(\d+)(?::(\d+))?\}|\$(\d+)|\$ARGUMENTS|\$@/g,
    (_whole, braced?: string, fallback?: string, from?: string, length?: string, bare?: string) => {
      placeholders = true;
      if (braced !== undefined) return fallback !== undefined && nth(braced) === "" ? fallback : nth(braced);
      if (bare !== undefined) return nth(bare);
      if (from !== undefined) {
        const start = Math.max(Number(from), 1) - 1;
        return args.slice(start, length === undefined ? undefined : start + Number(length)).join(" ");
      }
      return args.join(" ");
    },
  );
  return { text, placeholders };
}
