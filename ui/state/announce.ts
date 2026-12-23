/**
 * What a screen reader is told while Quartermaster works (issue #111): a reply once it is whole, and
 * whatever stops for the developer. Sighted, these are seen without moving the focus, so none of them
 * moves it. `components/announcer.tsx` holds the two live regions the words are put in.
 */
import { signal } from "@preact/signals";
import type { Progress } from "../../src/studio.ts";
import { runStatus } from "../../src/studio.ts";

export type Announcement = { id: number; text: string; urgent: boolean };
export const announcements = signal<readonly Announcement[]>([]);
/** Long enough to be read out; then gone, so nobody browsing the page meets old news. */
const KEPT_MS = 20_000;
let ids = 0;

/** Have `text` read out: at the next pause, or at once when it is `urgent` (work has stopped for an answer). */
export function announce(text: string, urgent = false): void {
  const said = text.trim();
  if (!said) return;
  const id = ++ids;
  announcements.value = [...announcements.peek(), { id, text: said, urgent }];
  setTimeout(() => { announcements.value = announcements.peek().filter((each) => each.id !== id); }, KEPT_MS);
}

/** The most of a reply that is read out unasked: the rest is in the conversation. */
const READ_OUT = 400;

/** A reply as it is spoken: without markdown's marks, its code blocks named, not spelled out, and cut at a word. */
export function spokenReply(markdown: string): string {
  const plain = markdown
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?(^\1[^\n]*$|$(?![\s\S]))/gm, "Code block. ")
    // A table's rows, each a phrase of its own; the line under its headings is only drawing.
    .replace(/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$\n?/gm, "")
    .replace(/^\s*\|(.*)\|\s*$/gm, (_row, cells: string) => cells.split("|").map((cell) => cell.trim()).filter(Boolean).join(", ") + ".")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+])\s+/gm, "")
    .replace(/(\*\*|__|`|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= READ_OUT) return plain;
  const cut = plain.slice(0, READ_OUT);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), READ_OUT - 40))}… The rest is in the conversation.`;
}

/** How a turn ended, in words: the shown session's reply is read out, another's is only told of. */
export function turnWords(turn: { ok: boolean; interrupted: boolean; reply?: string; failure?: string }, other?: string): string {
  if (turn.interrupted) return other ? `${other} was interrupted.` : "Interrupted.";
  if (!turn.ok) return `${other ? `${other} stopped on a problem.` : "The reply stopped on a problem."}${turn.failure ? ` ${turn.failure}` : ""}`;
  if (other) return `${other} has replied.`;
  return turn.reply ? `Quartermaster: ${spokenReply(turn.reply)}` : "Finished, with no reply.";
}

/** What a change in a goal or workflow is told as; undefined for one that asks nothing and ends nothing. */
export function runWords(before: Progress | undefined, now: Progress | undefined): { text: string; urgent: boolean } | undefined {
  if (!now || (before?.id === now.id && before.status === now.status)) return undefined;
  if (now.status !== "blocked" && now.status !== "approval" && now.status !== "complete" && now.status !== "paused") return undefined;
  const what = now.plan.kind === "goal" ? "Goal" : now.plan.kind === "workers" ? "Delegated work" : "Workflow";
  const status = now.status === "approval" ? "Waiting for your approval" : runStatus(now);
  const note = now.status === "complete" ? "" : now.note.replace(/^BLOCKED:\s*/, "");
  return { text: `${what}: ${status}.${note ? ` ${spokenReply(note)}` : ""}`, urgent: now.status === "blocked" || now.status === "approval" };
}
