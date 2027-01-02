import { Type } from "@mariozechner/pi-ai";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN_EXTENSIONS, type BuiltinExtension } from "../extensions/index.ts";
import { qmHome, sessionsDir } from "./paths.ts";
import { readEvents } from "./record.ts";
import { Dialogs } from "./dialogs.ts";
import { WINDOWS_DESKTOP } from "./tools/windows-desktop.ts";
import { ExtensionEvents } from "./extension-events.ts";
import { resolvePrompt } from "./prompts.ts";
import { ConfigError, PROJECT_FOLDER, projectFileName, TOOL_NAMES, type LoadedSettings } from "./settings.ts";
import { type ExtensionLayer, type ExtensionSource, type ExtensionTool, type ExtensionCommand, type RegisteredTool, type ToolSource, type ExtensionSessionInfo, type ExtensionApi, type SessionExtensions, ExtensionWarnings } from "./extension-api.ts";
export * from "./extension-api.ts";

/** Run cleanups once, each on its own: one that throws or rejects does not stop the rest. */
function cleanupsOf(cleanups: (() => void | Promise<void>)[]): () => Promise<void> {
  let done: Promise<void> | undefined;
  return () =>
    (done ??= Promise.all(
      cleanups.splice(0).map(async (cleanup) => {
        try {
          await cleanup();
        } catch {
          // A cleanup that fails must not stop the session's end.
        }
      }),
    ).then(() => {}));
}

/** An extension that cannot be loaded: its file cannot be imported, has no factory, its factory throws, or it registers what it may not. */
export class ExtensionError extends ConfigError {
  constructor(file: string, what: string) {
    super(file, what);
    this.message = `the extension ${file} ${what}`;
  }
}

/** Names commands that are not extensions' to take. */
const RESERVED_COMMANDS = new Set(["handoff", "end", "exit"]);

/** The extension files of one folder, by name: `<name>.ts`, `<name>.js`, `<name>/index.ts`, `<name>/index.js`. */
function filesIn(folder: string): { name: string; path: string }[] {
  if (!existsSync(folder)) return [];
  const found = new Map<string, string>();
  for (const entry of readdirSync(folder).sort()) {
    const full = join(folder, entry);
    let isFolder: boolean;
    try {
      isFolder = statSync(full).isDirectory();
    } catch {
      continue;
    }
    if (isFolder) {
      const index = ["index.ts", "index.js"].map((file) => join(full, file)).find((file) => existsSync(file));
      if (index && !found.has(entry)) found.set(entry, index);
    } else {
      const match = /^(.+)\.(ts|js)$/.exec(entry);
      if (match && !entry.endsWith(".d.ts") && !found.has(match[1]!)) found.set(match[1]!, full);
    }
  }
  return [...found].map(([name, path]) => ({ name, path }));
}

const sha256 = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");

type Found = ExtensionSource & { load(): Promise<unknown> };

/** Every extension a session in `cwd` would load, in order, after replacement by name and `extensions.off`. */
export function findExtensions(cwd: string, off: readonly string[], builtins: readonly BuiltinExtension[] = BUILTIN_EXTENSIONS): Found[] {
  const byName = new Map<string, Found>();
  for (const builtin of builtins) {
    // A built-in with nothing to do in this folder is not loaded, and so not listed (the MCP bridge without an mcp.json).
    if (builtin.wanted && !builtin.wanted(cwd)) continue;
    byName.set(builtin.name, {
      name: builtin.name,
      path: `builtin:${builtin.name}`,
      layer: "builtin",
      sha256: sha256(builtin.factory.toString()),
      load: async () => ({ default: builtin.factory }),
    });
  }
  const layers: { layer: ExtensionLayer; folder: string }[] = [
    { layer: "user", folder: join(qmHome(), "extensions") },
    { layer: "project", folder: join(cwd, PROJECT_FOLDER, "extensions") },
  ];
  for (const { layer, folder } of layers) {
    for (const { name, path } of filesIn(folder)) {
      const hash = sha256(readFileSync(path));
      // Replacing one of the same name moves it to its new layer's place in the order.
      byName.delete(name);
      byName.set(name, { name, path, layer, sha256: hash, load: () => import(`${path}?sha256=${hash}`) });
    }
  }
  return [...byName.values()].filter((found) => !off.includes(found.name));
}

/** What `loadExtensions` needs: the session's folder, its settings (for `extensions.off`), model and id. */
export type LoadOptions = {
  cwd: string;
  settings: LoadedSettings;
  model: string;
  /** The session's id: a new one's, or the continued one's. */
  sessionId: string;
  /** Built-in extensions; the bundled ones by default. */
  builtins?: readonly BuiltinExtension[];
};

/**
 * Load a session's extensions and call their factories, in order. Throws an
 * `ExtensionError` naming the file for one that cannot be loaded; nothing has
 * been written by then.
 */
export async function loadExtensions(options: LoadOptions): Promise<SessionExtensions> {
  const { cwd, settings, model, sessionId } = options;
  const found = findExtensions(cwd, settings.settings.extensions.off, options.builtins);
  const tools: RegisteredTool[] = [];
  const toolSources: ToolSource[] = [];
  const commands: ExtensionCommand[] = [];
  const agents: SessionExtensions["agents"] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  const usedProjectFiles: string[] = [];
  const prompts: Record<string, string> = {};
  const warnings = new ExtensionWarnings();
  let open = true;
  const session: ExtensionSessionInfo = Object.freeze({ id: sessionId, folder: cwd, model });
  const recordPath = join(sessionsDir(), `${sessionId}.jsonl`);
  const record = { events: () => (existsSync(recordPath) ? readEvents(recordPath) : []) };
  const paths = Object.freeze({ home: qmHome(), project: join(cwd, PROJECT_FOLDER) });
  const frozenSettings = deepFrozen(structuredClone(settings.settings));
  const dialogs = new Dialogs();
  const events = new ExtensionEvents();

  for (const extension of found) {
    const refuse = (what: string) => new ExtensionError(extension.path, what);
    const closed = (what: string) => {
      if (!open) throw refuse(`${what} after the session started: registration closes once session_start is written`);
    };
    const api: ExtensionApi = {
      registerTool(tool, options) {
        closed(`registers the tool "${tool?.name}"`);
        if (!tool || typeof tool.name !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name)) {
          throw refuse(`registers a tool without a usable name (letters, digits, "_" and "-", at most 64)`);
        }
        if (typeof tool.description !== "string" || typeof tool.execute !== "function" || typeof tool.parameters !== "object") {
          throw refuse(`registers the tool "${tool.name}" without a description, parameters and execute`);
        }
        if (tool.name === WINDOWS_DESKTOP || (TOOL_NAMES as readonly string[]).includes(tool.name)) throw refuse(`registers a tool named "${tool.name}", which is a built-in tool's name`);
        const taken = tools.find((t) => t.name === tool.name);
        if (taken) throw refuse(`registers a tool named "${tool.name}", which the extension "${taken.by}" registered first`);
        const source = typeof options?.source === "string" && options.source ? options.source : extension.name;
        tools.push({ ...(tool as unknown as ExtensionTool), by: extension.name, core: options?.core === true, source });
      },
      registerToolSource(name, list) {
        closed(`registers the tool source "${name}"`);
        if (typeof name !== "string" || !name || typeof list !== "function") throw refuse("registers a tool source without a name and a list function");
        toolSources.push({ name, by: extension.name, list });
      },
      registerCleanup(cleanup) {
        if (typeof cleanup !== "function") throw refuse("registers a cleanup that is not a function");
        cleanups.push(cleanup);
      },
      warn(text) {
        warnings.give({ kind: "extension", by: extension.name, text: String(text) });
      },
      useProjectFile(...parts) {
        closed(`names the project file "${parts.join("/")}"`);
        const name = projectFileName(...parts);
        if (!usedProjectFiles.includes(name)) usedProjectFiles.push(name);
      },
      prompt(name) {
        closed(`reads the prompt file "${name}"`);
        let read;
        try {
          read = resolvePrompt(String(name), cwd);
        } catch (error) {
          throw refuse(`reads the prompt file "${name}": ${messageOf(error)}`);
        }
        prompts[read.name] = read.source;
        const file = projectFileName("prompts", ...read.name.split("/"));
        if (read.layer === "project" && !usedProjectFiles.includes(file)) usedProjectFiles.push(file);
        return read.text;
      },
      registerAgent(name, text) {
        closed(`registers the agent "${name}"`);
        if (typeof name !== "string" || !name || typeof text !== "string") throw refuse("registers an agent without a name and its profile text");
        if (agents.some((agent) => agent.name === name)) throw refuse(`registers the agent "${name}", which is already registered`);
        // A project's extension speaks for the project: its agents are trusted no further than its files.
        agents.push({ name, layer: extension.layer === "project" ? "project" : "extension", source: `extension ${extension.name}`, text });
      },
      registerCommand(name, command) {
        closed(`registers the command "/${name}"`);
        if (typeof name !== "string" || !/^[a-z0-9][a-z0-9:_-]*$/.test(name)) {
          throw refuse(`registers a command without a usable name (lowercase letters, digits, ":", "_" and "-")`);
        }
        if (RESERVED_COMMANDS.has(name)) throw refuse(`registers the command "/${name}", which is Quartermaster's own`);
        if (!command || typeof command.description !== "string" || typeof command.run !== "function") {
          throw refuse(`registers the command "/${name}" without a description and run`);
        }
        const taken = commands.find((c) => c.name === name);
        if (taken) throw refuse(`registers the command "/${name}", which the extension "${taken.by}" registered first`);
        commands.push({ ...command, name, by: extension.name });
      },
      session,
      paths,
      settings: frozenSettings,
      record,
      Type,
      ui: dialogs.ui(extension.name),
      ...events.api(extension.name, refuse),
    };
    let module: unknown;
    try {
      module = await extension.load();
    } catch (error) {
      throw refuse(`cannot be imported: ${messageOf(error)}`);
    }
    const factory = (module as { default?: unknown } | undefined)?.default;
    if (typeof factory !== "function") throw refuse("has no default export to call: it must export a function, `export default function (qm) { ... }`");
    try {
      await factory(api);
    } catch (error) {
      if (error instanceof ExtensionError) throw error;
      throw refuse(`threw while it was being loaded: ${messageOf(error)}`);
    }
  }

  return {
    sessionId,
    session,
    sources: found.map(({ name, path, layer, sha256 }) => ({ name, path, layer, sha256: `sha256:${sha256}` })),
    tools,
    toolSources,
    commands,
    agents,
    projectFiles: [
      ...found.filter((f) => f.layer === "project").map((f) => projectFileName("extensions", ...relativeToExtensions(cwd, f.path))),
      ...usedProjectFiles,
    ],
    prompts,
    close() {
      open = false;
      events.close();
    },
    dialogs,
    warnings,
    cleanup: cleanupsOf(cleanups),
    events,
  };
}

/** An error's message, for a thrown value that may not be an `Error`. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A project extension's path under `.quartermaster/extensions/`, in parts. */
function relativeToExtensions(cwd: string, path: string): string[] {
  const base = join(cwd, PROJECT_FOLDER, "extensions");
  return path.slice(base.length).split(/[\\/]/).filter(Boolean);
}

/**
 * Run an extension's command. Returns the text it returned, if any. A command
 * that throws answers its error as an `ExtensionCommandError` naming the extension.
 */
export async function runExtensionCommand(command: ExtensionCommand, argument: string | undefined, extensions: SessionExtensions): Promise<string | undefined> {
  let output: unknown;
  try {
    output = await command.run(argument, { session: extensions.session });
  } catch (error) {
    throw new ExtensionCommandError(`/${command.name} (from the extension "${command.by}") failed: ${messageOf(error)}`);
  }
  return typeof output === "string" ? output : undefined;
}

/**
 * The extension command a typed line runs, as `/name` or `/name argument`,
 * with its argument trimmed (undefined when empty); undefined for any other line.
 */
export function commandLine(text: string, commands: readonly ExtensionCommand[]): { command: ExtensionCommand; argument: string | undefined } | undefined {
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const command = match && commands.find((c) => c.name === match[1]);
  if (!command) return undefined;
  const argument = match[2]?.trim();
  return { command, argument: argument ? argument : undefined };
}

/** An extension command that threw. */
export class ExtensionCommandError extends Error {}

/** A session with no extensions (tests and tools that make a bare session). */
export function noExtensions(sessionId: string): SessionExtensions {
  return {
    sessionId,
    session: { id: sessionId, folder: "", model: "" },
    sources: [],
    tools: [],
    toolSources: [],
    commands: [],
    agents: [],
    projectFiles: [],
    close() {},
    dialogs: new Dialogs(),
    warnings: new ExtensionWarnings(),
    cleanup: async () => {},
    events: new ExtensionEvents(),
  };
}

/** One line for a session header naming its extensions, or undefined when it has none. */
export function extensionsLine(sources: readonly ExtensionSource[]): string | undefined {
  if (sources.length === 0) return undefined;
  return `Extensions: ${sources.map((s) => `${s.name} (${s.layer})`).join(", ")}`;
}

/** A value made read-only all the way down. */
function deepFrozen<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFrozen(inner);
  }
  return value;
}
