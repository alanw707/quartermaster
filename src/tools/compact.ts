import { Type } from "@mariozechner/pi-ai";
import { resolve } from "node:path";
import type { SeenFiles } from "../checkpoints/seen.ts";

/** Only direct tools in the opt-in arm. Keep the original exact forms available. */
export function compactDefinition<T extends { name: string; parameters: any }>(tool: T): T {
  const extra = tool.name === "edit" && tool.parameters.properties?.oldText
    ? { range: Type.String({ description: "Instead of oldText: snapshot:first:last from the latest numbered read (offset/limit). Inclusive unique lines, excluding final line ending. Read again after edits." }) }
    : tool.name === "tasks" && tool.parameters.properties?.items
      ? { statuses: Type.String({ description: "Instead of items after a full list in this run (resend after resume): one letter per task in order, p pending, w in progress, d done." }) }
      : undefined;
  if (!extra) return tool;
  const parameters = { ...tool.parameters, properties: { ...tool.parameters.properties, ...extra },
    required: (tool.parameters.required ?? []).filter((key: string) => key !== (tool.name === "edit" ? "oldText" : "items")) };
  return { ...tool, parameters };
}

/** Whether a session's recorded tool definitions are the compact interface's (as `compactDefinition` makes them). */
export function compactRecorded(tools: readonly { name?: unknown; parameters?: any }[]): boolean {
  return tools.some((t) => (t.name === "edit" && t.parameters?.properties?.range) || (t.name === "tasks" && t.parameters?.properties?.statuses));
}

/** A ranged read's numbered lines with the snapshot footer an edit `range` names. */
export type SnapshotRead = { text: string; hash: string; first: number; lines: string[] };

/**
 * What a compact session sends for a read in place of its preview, or undefined when it sends the preview.
 * Decided from what the record keeps (the call, the result's details, the stored output and the cap), so the
 * runner and `qm replay` decide it alike: the footer is added after the preview rules, and is not in the store.
 */
export function snapshotRead(call: {
  toolName: string; args: unknown; details: unknown; isError: boolean; changed: boolean; shown: string; full: string; cap: number;
}): SnapshotRead | undefined {
  if (call.toolName !== "read" || call.isError || call.changed) return undefined;
  const hash = (call.details as { fileSha256?: unknown } | undefined)?.fileSha256;
  const range = call.args as { offset?: number; limit?: number } | undefined;
  if (typeof hash !== "string" || !(range?.offset || range?.limit)) return undefined;
  const numbered = call.shown;
  if (numbered !== call.full || numbered.length + 30 > call.cap || numbered.length > 65536) return undefined;
  const rows = numbered.split("\n");
  const footer = /^\[lines (\d+)-(\d+) of \d+\]$/.exec(rows.pop() ?? "");
  if (!footer || rows.length !== Number(footer[2]) - Number(footer[1]) + 1) return undefined;
  const first = Number(footer[1]);
  if (!rows.every((row, i) => row.startsWith(`${first + i}\t`))) return undefined;
  return { text: numbered + `\n[snapshot ${hash.slice(0, 16)}]`, hash, first, lines: rows.map(row => row.slice(row.indexOf("\t") + 1)) };
}

/** One bounded displayed range, never a read from disk on the model's behalf.
 * A resumed session must read again or use exact text. No new persistent state. */
export class CompactCalls {
  private read?: { path: string; hash: string; first: number; lines: string[] };
  private tasks?: string[];

  constructor(private cwd: string, private seen: SeenFiles) {}

  rememberTasks(items: { content: string }[]) {
    this.tasks = items.map(item => item.content);
  }

  rememberRead(path: string, read: SnapshotRead): void {
    this.read = { path, hash: read.hash, first: read.first, lines: read.lines };
  }

  // Resolve before permissions, validation by the original tool, and recovery logging.
  // The assistant message keeps the original compact arguments for wire replay.
  expand(name: string, raw: unknown): unknown {
    if (!raw || typeof raw !== "object") return raw;
    const args = raw as Record<string, unknown>;
    if (name === "tasks") {
      if (args.statuses === undefined && Array.isArray(args.items)) return args;
      // Ignore formatting between codes without changing the original arguments used for replay.
      const codes = typeof args.statuses === "string" ? args.statuses.replace(/[ \t\r\n]/g, "") : args.statuses;
      if (args.items !== undefined || !this.tasks || typeof codes !== "string" || codes.length !== this.tasks.length || /[^pwd]/.test(codes)) {
        throw new Error("Send the full task list or one p/w/d status per existing item.");
      }
      return { items: this.tasks.map((content, i) => ({ content, status: codes[i] === "p" ? "pending" : codes[i] === "w" ? "in_progress" : "done" })) };
    }
    if (name !== "edit" || (args.range === undefined && typeof args.oldText === "string")) return args;
    const match = typeof args.range === "string" && /^([a-f0-9]{16}):(\d+):(\d+)$/.exec(args.range);
    const read = this.read;
    if (args.oldText !== undefined || !match || !read || read.path !== args.path || match[1] !== read.hash.slice(0, 16) ||
        this.seen.get(resolve(this.cwd, read.path)) !== read.hash) {
      throw new Error("Use oldText or a current snapshot:first:last. Read the range again.");
    }
    const start = Number(match[2]) - read.first, end = Number(match[3]) - read.first;
    if (start < 0 || end < start || end >= read.lines.length) throw new Error("Range outside the numbered read.");
    const oldText = read.lines.slice(start, end + 1).join("\n").replace(/\r$/, "");
    if (!oldText) throw new Error("Range is empty. Include unique surrounding lines.");
    return { path: read.path, oldText, newText: args.newText };
  }
}
