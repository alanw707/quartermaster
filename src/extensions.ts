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
import { ConfigError, PROJECT_FOLDER, projectFileName, TOOL_NAMES, type LoadedSettings } from "./settings.ts";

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

/** A registered tool, with the extension that registered it. */
export type RegisteredTool = ExtensionTool & { by: string; core: boolean };

/** The session an extension is loaded for, as its factory and commands see it. Read-only. */
export type ExtensionSessionInfo = {
  readonly id: string;
  /** The session's folder. */
  readonly folder: string;
  readonly model: string;
};

/** The object an extension's factory is called with. */
export type ExtensionApi = {
  /** Add a tool to the session's tool set. `core` asks for it to be sent in full (ticket 02); config decides. */
  registerTool<P extends TSchema>(tool: ExtensionTool<P>, options?: { core?: boolean }): void;
  /** Add a slash command, listed and run by the composer and by `qm run`. */
  registerCommand(name: string, command: ExtensionCommandSpec): void;
  session: ExtensionSessionInfo;
  paths: { readonly home: string; readonly project: string };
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
  commands: ExtensionCommand[];
  /** The project's extension files, as `session_start.projectFiles` lists them. */
  projectFiles: string[];
  /** Ends registration: called once `session_start` is written. */
  close(): void;
  /** The dialogs the extensions ask (ticket 04); the session attaches itself once started. */
  dialogs: Dialogs;
  /** The extensions' event handlers and messages (ticket 03); the session attaches itself once started. */
  events: ExtensionEvents;
};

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
  const commands: ExtensionCommand[] = [];
  let open = true;
  const session: ExtensionSessionInfo = Object.freeze({ id: sessionId, folder: cwd, model });
  const recordPath = join(sessionsDir(), `${sessionId}.jsonl`);
  const record = { events: () => (existsSync(recordPath) ? readEvents(recordPath) : []) };
  const paths = Object.freeze({ home: qmHome(), project: join(cwd, PROJECT_FOLDER) });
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
        tools.push({ ...(tool as unknown as ExtensionTool), by: extension.name, core: options?.core === true });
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
    commands,
    projectFiles: found.filter((f) => f.layer === "project").map((f) => projectFileName("extensions", ...relativeToExtensions(cwd, f.path))),
    close() {
      open = false;
      events.close();
    },
    dialogs,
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
  return { sessionId, session: { id: sessionId, folder: "", model: "" }, sources: [], tools: [], commands: [], projectFiles: [], close() {}, dialogs: new Dialogs(), events: new ExtensionEvents() };
}

/** One line for a session header naming its extensions, or undefined when it has none. */
export function extensionsLine(sources: readonly ExtensionSource[]): string | undefined {
  if (sources.length === 0) return undefined;
  return `Extensions: ${sources.map((s) => `${s.name} (${s.layer})`).join(", ")}`;
}
