import type { SessionEvent } from "../record.ts";

/**
 * HEAD moved (milestone eight, ticket 04): at a turn's start in a git
 * repository, HEAD is compared with the last HEAD the session saw, and when
 * it moved the model is told in a recorded notice before the developer's message.
 */

/** A `head_moved` event's fields: the HEAD before and now, and the commits in `to` that are not in `from`, newest first. */
export type HeadMoved = { from: string; to: string; commits: { sha: string; subject: string }[] };

/** How many commits the notice lists by subject; the rest are counted. */
const LISTED = 10;

const short = (sha: string) => sha.slice(0, 7);

/**
 * The last HEAD a session's record says it saw: the last `head_moved`'s `to`,
 * else its first `workspace` event's HEAD (the one at `session_start`). A
 * continued session's later `workspace` events are not counted: the model was
 * never told of them, so a move while the session was ended is told at its next turn.
 */
export function lastSeenHead(events: readonly SessionEvent[]): string | null {
  const moved = events.findLast((event) => event.type === "head_moved");
  if (moved && typeof moved.to === "string") return moved.to;
  const workspace = events.find((event) => event.type === "workspace");
  const head = (workspace?.git as { head?: unknown } | undefined)?.head;
  return typeof head === "string" ? head : null;
}

/** The notice the model is sent, and `qm run` prints. */
export function headMovedText({ from, to, commits }: HeadMoved): string {
  const listed = commits.slice(0, LISTED).map((commit) => `${short(commit.sha)} ${commit.subject}`);
  const more = commits.length > LISTED ? `; and ${commits.length - LISTED} more` : "";
  const what =
    commits.length === 0
      ? " It has no commits that were not there before: a reset, or a switch to another branch or an older commit."
      : ` ${commits.length === 1 ? "1 new commit" : `${commits.length} new commits`}: ${listed.join("; ")}${more}.`;
  return `HEAD moved from ${short(from)} to ${short(to)} since your last turn.${what} Files may have changed; read them again before relying on what you read earlier.`;
}
