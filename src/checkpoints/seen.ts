import { resolve } from "node:path";
import type { SessionEvent } from "../record.ts";
import { sha256 } from "./store.ts";
import { asOp } from "../tools/file-op.ts";

/**
 * The stale-file guard's memory (milestone eight, ticket 03): for each file,
 * the SHA-256 of its content as this session last saw it, through `read`,
 * `write` or `edit`. Each of those reports it in its result's
 * `details.fileSha256`, so the memory is rebuilt from the record when a
 * session is continued (`fromRecord`), and kept up to date by the runner as
 * results come in (`noteResult`), the same way.
 */

/** The tools whose results say what the session saw of a file. */
const SEEING = new Set(["read", "write", "edit"]);

/** The refusal when a file changed since the session last saw it, or was never seen. */
export function staleFileText(path: string): string {
  return `${path} changed since you last read it. Read it again before changing it.`;
}

/** A file's content hashed as the guard compares it: the SHA-256 of its text, as `read` returns it. */
export function textSha256(bytes: Buffer): string {
  return sha256(bytes.toString("utf8"));
}

/** A tool call as the guard needs it: the tool that ran (for `use_tool`, the one it called) and its arguments. */
export type SeenCall = { name: string; args: unknown };

export class SeenFiles {
  constructor(private readonly explainReads = false) {}

  private readonly hashes = new Map<string, string>();

  /** Windows paths ignore case. */
  private key(full: string): string {
    const path = resolve(full);
    return process.platform === "win32" ? path.toLowerCase() : path;
  }

  /** The hash this session last saw for the file at `full`, or undefined when it never saw it. */
  get(full: string): string | undefined {
    return this.hashes.get(this.key(full));
  }

  set(full: string, hash: string): void {
    this.hashes.set(this.key(full), hash);
  }

  /**
   * Throw the stale-file refusal unless the session last saw the file at `full`
   * as it is now (`current`, its bytes). A file that does not exist (`null`) is new, and always allowed.
   */
  check(full: string, path: string, current: Buffer | null): void {
    if (current === null) return;
    const known = this.get(full);
    if (known === textSha256(current)) return;
    if (!this.explainReads) throw new Error(staleFileText(path));
    const reason = known === undefined ? "No file snapshot. Shell and grep do not count." : "File changed since the last snapshot.";
    throw new Error(`${reason} Use the read tool on ${JSON.stringify(path)} and review it before retrying.`);
  }

  /** Remember what a `read`, `write` or `edit` result says the session saw; `cwd` is the session's folder its path is relative to. */
  noteResult(cwd: string, call: SeenCall | undefined, details: unknown): void {
    if (!call) return;
    // A rename (milestone eleven) names each file it changed that the session had seen as it was: seen as renamed.
    if (call.name === "rename") {
      const files = (details as { seenFiles?: unknown } | undefined)?.seenFiles;
      if (!Array.isArray(files)) return;
      for (const file of files as { path?: unknown; fileSha256?: unknown }[]) {
        if (typeof file?.path === "string" && typeof file.fileSha256 === "string") this.set(resolve(cwd, file.path), file.fileSha256);
      }
      return;
    }
    if (!SEEING.has(call.name)) return;
    const hash = (details as { fileSha256?: unknown } | undefined)?.fileSha256;
    const path = (call.args as { path?: unknown } | undefined)?.path;
    if (typeof hash === "string" && typeof path === "string") this.set(resolve(cwd, path), hash);
  }

  /** The memory a session's record holds: every `read`, `write`, `edit` and `rename` result in order, each matched to its call. */
  static fromRecord(events: readonly SessionEvent[], cwd: string, explainReads = false): SeenFiles {
    const seen = new SeenFiles(explainReads);
    const calls = new Map<string, SeenCall>();
    for (const event of events) {
      if (event.type === "tool_call") calls.set(String(event.toolCallId), callOf(String(event.name), event.inner, event.arguments));
      else if (event.type === "tool_result") {
        const message = event.message as { toolCallId?: unknown; details?: unknown } | undefined;
        seen.noteResult(cwd, calls.get(String(message?.toolCallId)), message?.details);
      }
    }
    return seen;
  }
}

/**
 * A call as the guard reads it: a `use_tool` call as the tool it calls, with that tool's arguments; a `file` call
 * (milestone 7B) as the tool its op names (`read`, `write` or `edit`), with that tool's arguments.
 */
export function callOf(name: string, inner: unknown, args: unknown): SeenCall {
  if (typeof inner === "string") return asOp(inner, (args as { arguments?: unknown } | undefined)?.arguments);
  return asOp(name, args);
}
