import type { SessionEvent } from "./record.ts";
import type { CostReport } from "./sessions.ts";

// Drop the enclosing quotes, keeping the JSON escaping used in the argument total.
const escapedLength = (text: string) => JSON.stringify(text).length - 2;

/** Count nonblank, unchanged lines at either edge once, even for identical edits. */
function sharedEdgeLines(before: string, after: string): number {
  const a = before.split("\n"), b = after.split("\n");
  const limit = Math.min(a.length, b.length);
  let prefix = 0, suffix = 0, lines = 0;
  while (prefix < limit && a[prefix] === b[prefix]) {
    if (a[prefix]!.trim()) lines++;
    prefix++;
  }
  while (suffix < limit - prefix && a.at(-1 - suffix) === b.at(-1 - suffix)) {
    if (a.at(-1 - suffix)!.trim()) lines++;
    suffix++;
  }
  return lines;
}

/** Count serialized payloads, not estimated billing shares. No content leaves this projection. */
export function outputProfile(events: readonly SessionEvent[]) {
  const chars = { text: 0, arguments: 0, oldText: 0, replacement: 0, otherArguments: 0 };
  let repeatedLines = 0, calls = 0, edits = 0, retries = 0, failedRequests = 0;
  let reportedTurns = 0, reported = 0, outputWithLocalEstimates = 0, localTurns = 0;
  for (const event of events) {
    if (event.type === "turn_usage") {
      const output = (event.tokens as { output?: number } | undefined)?.output;
      if (typeof output !== "number" || event.requests === 0) continue;
      if (event.countedLocally) {
        localTurns++;
        outputWithLocalEstimates += output;
      } else {
        reportedTurns++;
        reported += output;
      }
    }
    if (event.type === "request_retry") retries++;
    if (event.type === "request_failed") failedRequests++;
    // tool_call mirrors the assistant block. Never count both, or include results or thinking signatures.
    if (event.type !== "assistant_message") continue;
    const content = (event.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === "text" && typeof part.text === "string") chars.text += part.text.length;
      if (part?.type !== "toolCall") continue;
      calls++;
      const args = part.arguments;
      if (!args || typeof args !== "object") continue;
      chars.arguments += JSON.stringify(args).length;
      const op = part.name === "file" ? args.op : part.name;
      if (op === "edit" && typeof args.oldText === "string" && typeof args.newText === "string") {
        edits++;
        repeatedLines += sharedEdgeLines(args.oldText, args.newText);
        chars.oldText += escapedLength(args.oldText);
        chars.replacement += escapedLength(args.newText);
      } else if (op === "write" && typeof args.content === "string") {
        chars.replacement += escapedLength(args.content);
      }
    }
  }
  chars.otherArguments = chars.arguments - chars.oldText - chars.replacement;
  return { reportedTurns, repeatedLines, reported, outputWithLocalEstimates, localTurns, chars, calls, edits, retries, failedRequests };
}

export type OutputProfile = ReturnType<typeof outputProfile>;

/** A tree response always starts at the root, even when opened from a worker. */
export function treeOutput(sessions: readonly (Pick<CostReport, "turns"> & { depth: number })[]) {
  let chief = 0, workers = 0, localTurns = 0;
  for (const session of sessions) {
    for (const turn of session.turns) {
      if (session.depth === 0) chief += turn.tokens.output;
      else workers += turn.tokens.output;
      if (turn.countedLocally) localTurns++;
    }
  }
  return { chief, workers, total: chief + workers, localTurns };
}
