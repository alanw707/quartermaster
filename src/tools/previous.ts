import { readFileSync, statSync } from "node:fs";
import { resolveInFolder } from "./context.ts";

/**
 * What a file held before a `write` call replaced it, so the app can show the
 * write as a diff (milestone four, ticket 09):
 *
 * - `null`: there was no file; everything written is new.
 * - `{ text }`: the file's whole content, when it is within the tool output cap.
 * - `{ omitted: "too_large", chars }` (or `bytes` when it was too big to read):
 *   there was a file, too large to carry; the app shows the new content only.
 *
 * It is carried on the `tool_call` and `permission_asked` events and the
 * record's `tool_call` event only. It is never part of a message, so it changes
 * nothing sent to the model nor the rebuild of a request (ADR-0003).
 */
export type PreviousContent = null | { text: string } | { omitted: "too_large"; chars?: number; bytes?: number };

/**
 * The previous content for a `write` call about to run in `cwd`; undefined for
 * any other tool, or when it cannot be told (a path outside the folder, a
 * folder, a file that cannot be read): the call itself then says what is wrong.
 */
export function previousContent(cwd: string, name: string, args: unknown, cap: number): PreviousContent | undefined {
  if (name !== "write") return undefined;
  const path = (args as { path?: unknown } | undefined)?.path;
  if (typeof path !== "string") return undefined;
  try {
    const full = resolveInFolder({ cwd }, path);
    let stat;
    try {
      stat = statSync(full);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      return undefined;
    }
    if (!stat.isFile()) return undefined;
    // A character is at least one byte of UTF-8 and at most four: past four bytes a
    // character of the cap, the text cannot fit, so it is not read at all.
    if (stat.size > cap * 4) return { omitted: "too_large", bytes: stat.size };
    const text = readFileSync(full, "utf8");
    return text.length <= cap ? { text } : { omitted: "too_large", chars: text.length };
  } catch {
    return undefined;
  }
}
