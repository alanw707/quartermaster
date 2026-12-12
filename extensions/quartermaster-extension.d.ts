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
    /**
     * A prompt file's text: the project's `.quartermaster/prompts/<name>`, else the user's
     * `~/.quartermaster/prompts/<name>`, else Quartermaster's built-in one (only built-in names resolve).
     * Read it while the factory runs; the session records where it came from.
     */
    prompt(name: string): string;
    readonly session: ExtensionSession;
    readonly paths: { readonly home: string; readonly project: string };
    /** The settings the session started with, read-only, as `qm config` lists them. */
    readonly settings: { readonly [section: string]: any };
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
    /**
     * Handle a session event. Register handlers while the factory runs. A handler may return only what its
     * event allows (`ExtensionEvents`); one that throws, or returns anything else, is recorded as a warning
     * naming the extension, and the session goes on.
     */
    on<E extends keyof ExtensionEvents>(event: E, handler: (event: ExtensionEvents[E]["event"]) => ExtensionEvents[E]["result"] | Promise<ExtensionEvents[E]["result"]>): void;
    /**
     * Send the model a message: recorded as a `user_message` with `by` set to this extension's name, and
     * sent with the user role. `steer`: after the running turn's current tool calls; `followUp`: once the
     * running turn would stop; `nextTurn` (the default while no turn runs): before the developer's next
     * message. With no turn running, a steer or follow-up waits for the next turn as well, and
     * `triggerTurn` starts that turn now. Usable once the session has started.
     */
    sendMessage(text: string, options?: { deliverAs?: "steer" | "followUp" | "nextTurn"; triggerTurn?: boolean; prompt?: PromptRef }): void;
    /**
     * Record Improvement Proposals in the session's record, as `improvement_proposal` events by this extension.
     * Each changes one file (`target`) to `after` once the developer accepts it in the app (`retro.autoApply`
     * accepts each at once). Returns them as recorded, each with its id.
     */
    propose(proposals: readonly ProposalDraft[]): (ProposalDraft & { id: string; by: string })[];
  };

  /** A prompt file a message was made from, recorded with it: its name, its path or "builtin", and the SHA-256 of its text. */
  export type PromptRef = { name: string; source: string; hash: string };

  /** An Improvement Proposal: one file's new text, with its text when proposed (absent for a new file). */
  export type ProposalDraft = {
    kind: "memory_add" | "memory_update" | "memory_supersede" | "memory_remove" | "memory_conflict" | "file_edit";
    target: string;
    before?: string;
    after: string;
    memoryId?: string;
    supersedes?: { id: string; path: string };
    why?: string;
  };

  /**
   * A tool call as `tool_call` and `tool_result` handlers see it: for a call made through `use_tool`, the
   * tool it calls, by its own name and arguments, with `via: "use_tool"`. The arguments cannot be changed.
   */
  export type SeenToolCall = { readonly toolCallId: string; readonly name: string; readonly arguments: unknown; readonly via?: "use_tool" };

  /** Every event: what its handler is given, and the only things it may return. */
  export type ExtensionEvents = {
    /** The session has started (or been continued). */
    session_start: { event: { continued: boolean }; result: void };
    /** The session has ended. */
    session_end: { event: { reason: string }; result: void };
    /** The developer's typed message, before it is recorded: transform it (handlers chain), or handle it, and nothing is sent. */
    input: { event: { text: string }; result: { action: "transform"; text: string } | { action: "handled" } | { action: "continue" } | void };
    turn_start: { event: { turn: number }; result: void };
    /** A message returned here is sent before the developer's next message, as `sendMessage(message, { deliverAs: "nextTurn" })`. */
    turn_end: { event: { turn: number; ok: boolean; interrupted: boolean }; result: { message: string } | void };
    /** Block the call: the tool never runs, the model is told `reason`, and the record's `permission` says `how: "extension"`. */
    tool_call: { event: SeenToolCall; result: { block: true; reason?: string } | void };
    /** Change the result before it is recorded and sent: the record names this extension in `changedBy`. */
    tool_result: { event: SeenToolCall & { content: (TextContent | ImageContent)[]; isError: boolean }; result: { content?: (TextContent | ImageContent)[]; isError?: boolean } | void };
    /** The developer is ending the session: return a prompt to run one more turn with it first. */
    /**
     * One more turn before the session ends, with `turn` as its prompt (`prompt`: the prompt file it came from).
     * `reply` is given that turn's reply. When the session ends by Handoff (`reason: "handoff"`), `turn` is added
     * to the Handoff's drafting instruction instead, and `reply` is given the drafting reply and returns what is
     * left of it for the Handoff.
     */
    session_ending: { event: { reason: string }; result: { turn: string; prompt?: PromptRef; reply?: (text: string) => string | void } | void };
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
