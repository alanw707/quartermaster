import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import { validateToolArguments, type AssistantMessage, type ToolCall } from "@mariozechner/pi-ai";

/**
 * Read-ahead for consecutive read-only tool calls (one assistant message asking for several reads or searches).
 *
 * The agent loop runs tool calls one at a time (`toolExecution: "sequential"`), so each call's record events sit
 * together and in order: its `tool_call`, its `permission`, its result. That stays so. What changes is when the
 * work of a pure lookup is done: once the loop lets the first of a run of such calls through, the next few in the
 * same message start at once, and when the loop reaches each of them it takes the result already under way. The
 * loop still decides each one's permission first, in order; a call it blocks (an interrupt) has its result dropped.
 *
 * Only tools whose execution changes nothing and records nothing are read ahead: reading a file, the search tools,
 * the code lookups and memory. Not the browser (it records each action), `tool_search` (it may add to the lookup and
 * record so), `delegate`, `stage_done`, `job` or anything an extension or MCP server provides, and never a call
 * through `use_tool`.
 */

/** The tools whose calls may run ahead of their turn, and `file` with its read op. */
const PURE = new Set(["read", "grep", "find", "ls", "definition", "references", "diagnostics", "memory_search", "memory_get"]);
/** Calls started ahead of the loop at most, besides the one it runs. */
const AHEAD = 7;

export class ReadAhead {
  private readonly pending = new Map<string, Promise<AgentToolResult<unknown>>>();
  /** Each wrapped tool's own `execute`, by name: what a call read ahead runs. */
  private readonly originals = new Map<string, AgentTool<any>["execute"]>();
  private message: AssistantMessage | undefined;

  /**
   * `allowedUnasked(name, args)`: whether the permission check would let the call through without asking anyone,
   * as read-only (the same check the loop's `beforeToolCall` makes). `enabled()`: whether reading ahead is on at all
   * now; off while an extension handles `tool_call`, as its handler may block a call before it runs.
   */
  constructor(
    private readonly tools: () => readonly AgentTool<any>[],
    private readonly allowedUnasked: (name: string, args: unknown) => boolean,
    private readonly enabled: () => boolean = () => true,
  ) {}

  /** Whether calls of a tool by this name may ever run ahead, so the tool is wrapped. */
  static wraps(name: string): boolean {
    return PURE.has(name) || name === "file";
  }

  /** Whether this call may run ahead: a pure tool, or a `file` read. */
  static pure(name: string, args: unknown): boolean {
    return PURE.has(name) || (name === "file" && (args as { op?: unknown } | undefined)?.op === "read");
  }

  /**
   * The loop let `toolCallId` of `message` through. When it is a pure call, the pure calls right after it in the
   * message (up to AHEAD) start now, each with its own copy of its checked arguments.
   */
  allowed(message: AssistantMessage, toolCallId: string, signal?: AbortSignal): void {
    if (message !== this.message) {
      this.pending.clear();
      this.message = message;
    }
    if (!this.enabled() || signal?.aborted) return;
    const calls = message.content.filter((part): part is ToolCall => part.type === "toolCall");
    const at = calls.findIndex((call) => call.id === toolCallId);
    if (at < 0 || !ReadAhead.pure(calls[at]!.name, calls[at]!.arguments)) return;
    for (const call of calls.slice(at + 1, at + 1 + AHEAD)) {
      if (this.pending.has(call.id)) continue;
      const tool = this.tools().find((t) => t.name === call.name);
      const execute = this.originals.get(call.name);
      if (!tool || !execute || tool.prepareArguments || !ReadAhead.pure(call.name, call.arguments)) return;
      let args: unknown;
      try {
        // Validation may coerce in place: the loop validates the call's own arguments again when it gets there.
        args = validateToolArguments(tool, { ...call, arguments: structuredClone(call.arguments) });
      } catch {
        return;
      }
      if (!this.allowedUnasked(call.name, args)) return;
      const run = Promise.resolve().then(() => execute(call.id, args, signal));
      // A result never taken (the loop blocked the call) is dropped, its failure with it.
      run.catch(() => {});
      this.pending.set(call.id, run);
    }
  }

  /** The tool with its `execute` taking a result already under way for the call, when there is one. */
  wrap<T extends AgentTool<any>>(tool: T): T {
    const execute = tool.execute.bind(tool);
    this.originals.set(tool.name, execute);
    return {
      ...tool,
      execute: (toolCallId: string, args: unknown, signal?: AbortSignal, onUpdate?: Parameters<T["execute"]>[3]) => {
        const ahead = this.pending.get(toolCallId);
        if (ahead) {
          this.pending.delete(toolCallId);
          return ahead;
        }
        return execute(toolCallId, args, signal, onUpdate);
      },
    };
  }
}
