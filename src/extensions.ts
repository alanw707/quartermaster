import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type TSchema } from "@mariozechner/pi-ai";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN_EXTENSIONS, type BuiltinExtension } from "../extensions/index.ts";
import { qmHome, sessionsDir } from "./paths.ts";
import { readEvents, type SessionEvent } from "./record.ts";
import { Dialogs, type ExtensionUi } from "./dialogs.ts";
import { ExtensionEvents, type ExtensionEventsApi } from "./extension-events.ts";
import { resolvePrompt } from "./prompts.ts";
import { ConfigError, PROJECT_FOLDER, projectFileName, TOOL_NAMES, type LoadedSettings, type Settings } from "./settings.ts";

/**
 * Extensions (milestone five, ticket 01; ADR-0013).
 *
 * An extension is a `*.ts` or `*.js` file, or a folder holding `index.ts` or
 * `index.js`, one level deep in an extensions folder. Three layers, a later
 * one replacing an earlier one of the same name:
 *
 *   1. `builtin`: `extensions/` in this repository, bundled into `qm.exe`;
 *   2. `user`: `<Quartermaster home>/extensions/`;
 *   3. `project`: `<session folder>/.quartermaster/extensions/`.
 *
 * `extensions.off` in config leaves an extension out by name.
 *
 * Each is imported with no build step, by its path with the file's SHA-256
 * as a query, so an edited file is imported afresh by the next session while
 * a running one keeps the code it started with. (A plain path, not a
 * `file:` URL: Bun keys its module cache on a URL without its query.) Its default export, the
 * factory, is called once per session with the API, before `session_start`
 * is written. A factory that throws stops the start, naming the file.
 * Registration closes once `session_start` is written: the tool set and the
 * commands are fixed for the session (ADR-0006).
 *
 * Loading is asynchronous (`import()` and the factory may both wait), and the
 * `Session` constructor is not, so a client loads a session's extensions
 * first and hands them to the constructor, which closes them.
 */

/** Where an extension was found: bundled into `qm.exe`, the user's folder, or the project's. */
export type ExtensionLayer = "builtin" | "user" | "project";

/** One extension, as `session_start.extensions` records it. */
export type ExtensionSource = {
  name: string;
  /** The file imported (`index.ts` for a folder), or `builtin:<name>` for a built-in. */
  path: string;
  layer: ExtensionLayer;
  sha256: string;
};

/** A tool an extension registers. */
export type ExtensionTool<P extends TSchema = TSchema> = Omit<AgentTool<P>, "description"> & {
  description: string;
  /** A read-only tool runs without asking, like `read`. */
  readOnly?: boolean;
};

/** What a command's `run` is given besides its argument. */
export type CommandContext = {
  /** The session the command runs in. */
  session: ExtensionSessionInfo;
};

/** A command an extension registers. */
export type ExtensionCommandSpec = {
  /** One line for the composer's menu. */
  description: string;
  /** What follows the name, shown in the menu; absent for a command that takes nothing. */
  argument?: string;
  /** It may run while a turn runs; by default it waits, as Send does. */
  whileBusy?: boolean;
  /** Runs the command. A string returned is shown to the developer. */
  run(argument: string | undefined, context: CommandContext): void | string | Promise<void | string>;
};

/** A registered command, with the extension that registered it. */
export type ExtensionCommand = ExtensionCommandSpec & { name: string; by: string };

/** A registered tool, with the extension that registered it and the source its catalogue line names (the extension's name unless it gave one). */
export type RegisteredTool = ExtensionTool & { by: string; core: boolean; source: string };

/**
 * A source of tools not known when the session starts (an MCP server with no
 * catalogue yet, ticket 08). The catalogue line names it; the first
 * `tool_search` asks it for its tools, which join the lookup for the rest of
 * the session, recorded as `lookup_added`.
 */
export type ToolSource = { name: string; by: string; list(): Promise<ExtensionTool[]> };

/** The session an extension is loaded for, as its factory and commands see it. Read-only. */
export type ExtensionSessionInfo = {
  readonly id: string;
  /** The session's folder. */
  readonly folder: string;
  readonly model: string;
};

/** The object an extension's factory is called with. */
export type ExtensionApi = {
  /**
   * Add a tool to the session's tool set. `core` asks for it to be sent in full (ticket 02); config decides.
   * `source` names what `tool_search`'s catalogue line lists it under; the extension's name by default.
   */
  registerTool<P extends TSchema>(tool: ExtensionTool<P>, options?: { core?: boolean; source?: string }): void;
  /** Add a source whose tools are listed only when a `tool_search` asks (ticket 08). Its tools sit behind the lookup. */
  registerToolSource(name: string, list: () => Promise<ExtensionTool[]>): void;
  /** Run `cleanup` when the session ends, after `session_end` is written: stop what the extension started. Errors are ignored. */
  registerCleanup(cleanup: () => void | Promise<void>): void;
  /** Record a `warning` naming the extension, and show it. One given before the session starts is recorded once it has. */
  warn(text: string): void;
  /** Name a file under `.quartermaster/` the extension read, as `session_start.projectFiles` lists it, e.g. `useProjectFile("mcp.json")`. */
  useProjectFile(...parts: string[]): void;
  /** Add an agent the chief can give jobs to: its name and its profile file's text (frontmatter and instructions). */
  registerAgent(name: string, text: string): void;
  /** Add a slash command, listed and run by the composer and by `qm run`. */
  registerCommand(name: string, command: ExtensionCommandSpec): void;
  /**
   * A prompt file's text (ADR-0012), as the project's `.quartermaster/prompts/<name>`, else the user's
   * `~/.quartermaster/prompts/<name>`, else the built-in (ticket 07). Read while the factory runs: its source
   * is recorded in `session_start.prompts`, and a project file is listed among the project files.
   */
  prompt(name: string): string;
  session: ExtensionSessionInfo;
  paths: { readonly home: string; readonly project: string };
  /** The settings the session starts with, read-only (ticket 10: the retrospective reads `retro`). */
  settings: Readonly<Settings>;
  /** Read-only access to the session's record. */
  record: { events(): readonly SessionEvent[] };
  /** TypeBox, for a tool's `parameters`: an extension needs no `node_modules` of its own. */
  Type: typeof Type;
  /** Dialogs (ticket 04): ask the developer, in the app or on the terminal; each answer is recorded. Usable once the session has started. */
  ui: ExtensionUi;
} & ExtensionEventsApi;

export type ExtensionFactory = (api: ExtensionApi) => void | Promise<void>;

/** A session's extensions, loaded and their factories called. */
export type SessionExtensions = {
  /** The session id the extensions were told; the session takes it. */
  sessionId: string;
  /** The session as the extensions were told it, for a command's context. */
  session: ExtensionSessionInfo;
  /** In load order, as `session_start.extensions` lists them. */
  sources: ExtensionSource[];
  tools: RegisteredTool[];
  /** Sources whose tools a `tool_search` lists (ticket 08). */
  toolSources: ToolSource[];
  commands: ExtensionCommand[];
  /** Agent profiles the extensions register, as files of their layer. */
  agents: import("./agents/profiles.ts").AgentFile[];
  /** The project's extension files, and the project files they read, as `session_start.projectFiles` lists them. */
  projectFiles: string[];
  /** The prompt files the extensions read (`prompt`), by name: each one's path or "builtin", for `session_start.prompts` (ticket 07). */
  prompts?: Record<string, string>;
  /** Ends registration: called once `session_start` is written. */
  close(): void;
  /** The dialogs the extensions ask (ticket 04); the session attaches itself once started. */
  dialogs: Dialogs;
  /** Warnings the extensions give (ticket 08); the session attaches itself once started, and gets those given before. */
  warnings: ExtensionWarnings;
  /** Run every cleanup the extensions registered (the session calls it when it ends). Once only; never throws. */
  cleanup(): Promise<void>;
  /** The extensions' event handlers and messages (ticket 03); the session attaches itself once started. */
  events: ExtensionEvents;
};

/** A warning an extension gave, as the record's `warning` holds it. */
export type ExtensionWarning = { kind: "extension"; by: string; text: string };

/** Extensions' warnings: held until the session attaches, then handed to it as they come. */
export class ExtensionWarnings {
  private held: ExtensionWarning[] = [];
  private sink: ((warning: ExtensionWarning) => void) | undefined;

  give(warning: ExtensionWarning): void {
    if (this.sink) this.sink(warning);
    else this.held.push(warning);
  }

  attach(sink: (warning: ExtensionWarning) => void): void {
    this.sink = sink;
    for (const warning of this.held.splice(0)) sink(warning);
  }
}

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
        if ((TOOL_NAMES as readonly string[]).includes(tool.name)) throw refuse(`registers a tool named "${tool.name}", which is a built-in tool's name`);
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
