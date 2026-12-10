/**
 * Types for writing a Quartermaster extension, for editors. Shipped next to
 * `qm.exe` by `bun run build`; nothing requires it. To use it, put it beside
 * your extension (or anywhere your editor's TypeScript sees it) and write:
 *
 *   import type { ExtensionApi } from "@quartermaster/extension";
 *
 *   export default function (qm: ExtensionApi) {
 *     qm.registerCommand("hello", { description: "Say hello", run: () => "Hello." });
 *   }
 *
 * An extension is a `*.ts` or `*.js` file, or a folder with `index.ts` or
 * `index.js`, in `~/.quartermaster/extensions/` or `.quartermaster/extensions/`.
 * Its default export is called once per session, before the session starts.
 *
 * `test/extensions.test.ts` checks that Quartermaster's API satisfies these types.
 */
declare module "@quartermaster/extension" {
  /** Text in a tool result. */
  export type TextContent = { type: "text"; text: string };
  /** An image in a tool result, base64. */
  export type ImageContent = { type: "image"; data: string; mimeType: string };

  /** What a tool's `execute` returns: the content the model is sent, and details it is not. */
  export type ToolResult = { content: (TextContent | ImageContent)[]; details: unknown };

  /** A tool for `registerTool`. */
  export type ExtensionTool<Params = any> = {
    /** Letters, digits, `_` and `-`, at most 64; not a built-in tool's name. */
    name: string;
    /** A short name for the app's tool card. */
    label: string;
    /** What the model reads about the tool. */
    description: string;
    /** A TypeBox schema: build it with `qm.Type`. */
    parameters: object;
    /** A read-only tool runs without asking, as `read` does. */
    readOnly?: boolean;
    execute(toolCallId: string, params: Params, signal?: AbortSignal, onUpdate?: (partial: ToolResult) => void): Promise<ToolResult>;
  };

  /** The session an extension is loaded for. */
  export type ExtensionSession = {
    readonly id: string;
    /** The session's folder. */
    readonly folder: string;
    readonly model: string;
  };

  /** A command for `registerCommand`. */
  export type ExtensionCommand = {
    /** One line for the composer's menu. */
    description: string;
    /** What follows the name, shown in the menu; leave it out for a command that takes nothing. */
    argument?: string;
    /** It may run while a turn runs; by default it waits, as Send does. */
    whileBusy?: boolean;
    /** A string returned is shown to the developer. */
    run(argument: string | undefined, context: { session: ExtensionSession }): void | string | Promise<void | string>;
  };

  /** One event of the session's record, as written to `~/.quartermaster/sessions/<id>.jsonl`. */
  export type SessionEvent = { seq: number; time: string; type: string; [field: string]: unknown };

  /** What an extension's default export is called with. */
  export type ExtensionApi = {
    /**
     * Add a tool to the session's tool set. `core` asks for it to be sent in full; config decides.
     * `source` names what `tool_search`'s catalogue line lists it under; the extension's name by default.
     */
    registerTool<Params = any>(tool: ExtensionTool<Params>, options?: { core?: boolean; source?: string }): void;
    /**
     * Add a source of tools not known yet: the session's first `tool_search` calls `list`, and the tools it
     * gives join the lookup for the rest of the session. The MCP bridge uses it for a server with no catalogue.
     */
    registerToolSource(name: string, list: () => Promise<ExtensionTool[]>): void;
    /** Run `cleanup` when the session ends: stop what the extension started. Errors are ignored. */
    registerCleanup(cleanup: () => void | Promise<void>): void;
    /** Record a warning naming the extension, and show it. One given while the factory runs is recorded once the session starts. */
    warn(text: string): void;
    /** Name a file under `.quartermaster/` the extension read, so the session lists it among its project files. */
    useProjectFile(...parts: string[]): void;
    /** Add a slash command, listed and run by the app's composer and by `qm run`. */
    registerCommand(name: string, command: ExtensionCommand): void;
    readonly session: ExtensionSession;
    readonly paths: { readonly home: string; readonly project: string };
    /** Read-only access to the session's record. */
    readonly record: { events(): readonly SessionEvent[] };
    /** TypeBox's `Type`, for a tool's `parameters`. */
    readonly Type: any;
    /**
     * Dialogs, shown in the app as a modal and by `qm run` on the terminal; each answer is recorded.
     * Usable once the session has started (from a command, a tool or an event), not while the factory runs.
     * A dialog not answered (Cancel, input ending, or the session ending) gives undefined.
     */
    readonly ui: ExtensionUi;
  };

  /** `qm.ui`. */
  export type ExtensionUi = {
    /** Yes or no. */
    confirm(title: string, message?: string): Promise<boolean | undefined>;
    /** One of `options`. */
    select(title: string, options: readonly string[]): Promise<string | undefined>;
    /** A line of text. */
    input(title: string, placeholder?: string): Promise<string | undefined>;
    /** Tell the developer something: a toast in the app, a line on stderr in `qm run`. Recorded; nothing is asked. */
    notify(message: string, level?: "info" | "warning" | "error"): void;
  };

  /** An extension's default export. */
  export type ExtensionFactory = (qm: ExtensionApi) => void | Promise<void>;
}
