import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type, type TSchema } from "@mariozechner/pi-ai";
import { join } from "node:path";
import { type SessionEvent } from "./record.ts";
import { Dialogs, type ExtensionUi } from "./dialogs.ts";
import { ExtensionEvents, type ExtensionEventsApi } from "./extension-events.ts";
import { type Settings } from "./settings.ts";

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
