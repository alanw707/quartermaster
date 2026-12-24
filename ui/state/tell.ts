/** Which session events are told to a screen reader, and in whose name (see `announce.ts`). */
import { effect } from "@preact/signals";
import { announce, runWords, turnWords } from "./announce.ts";
import { currentSessionId } from "./route.ts";
import { sessionName } from "./session-list.ts";
import { openSessions, sessionEvents, type LiveSession } from "./sessions.ts";

/** The last whole reply of the turn just ended, and the problem it stopped on, read back from the log's end. */
function lastWords(session: LiveSession): { reply?: string; failure?: string } {
  const entries = session.entries.peek();
  const out: { reply?: string; failure?: string } = {};
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.kind === "reply") { out.reply ??= entry.text.peek(); break; }
    if (entry.kind === "exchange" && entry.item?.kind === "reply" && entry.item.text) { out.reply ??= entry.item.text; break; }
    if (entry.kind === "exchange" && entry.item?.kind === "user") break;
    if (entry.kind === "line" && entry.cls === "failure") out.failure ??= entry.text.replace(/^qm: /, "");
  }
  return out;
}

/** A prompt's lines (`…: | command`) as one sentence. */
const sentence = (text: string) => text.replace(/\s*\n\s*(\|\s*)?/g, " ").replace(/([^.!?])$/, "$1.");

export function startTelling(): void {
  sessionEvents.add((session, event, before, now) => {
    const shown = currentSessionId.peek() === session.id;
    const name = shown ? undefined : sessionName(session.id);
    const of = (text: string) => (name ? `${name}: ${text}` : text);
    // The opening snapshot says where things stand; only what still waits is news.
    if (event.type === "stream_opened") return;
    if (event.type === "permission_asked") announce(`${of(sentence(event.description))}${shown ? " Press Enter in the message box to go to it." : ""}`, true);
    else if (event.type === "budget_asked") announce(of(`Budget reached. Work has stopped for your answer.${shown ? " Press Enter in the message box to go to it." : ""}`), true);
    else if (event.type === "turn_started" && shown) announce("Working.");
    else if (event.type === "turn_ended") {
      const words = lastWords(session);
      // A goal's question is told as the goal's, once the run says it waits.
      if (!(now.run && words.reply?.trimStart().startsWith("BLOCKED:"))) announce(turnWords({ ...event, ...words }, name));
    }
    const run = runWords(before.run, now.run);
    if (run) announce(of(run.text), run.urgent);
    if (shown && now.queue.length > before.queue.length) announce(now.queue.at(-1)?.kind === "steer" ? "Sent to the running work." : "Queued for after this reply.");
  });
  // A connection lost and found, in the session shown. A failed request has an alert of its own.
  let shown: string | undefined;
  let connection = "";
  effect(() => {
    const session = currentSessionId.value ? openSessions.value.get(currentSessionId.value) : undefined;
    const notice = session?.connectionNotice.value ?? "";
    const same = shown === session?.id;
    shown = session?.id;
    // Each new attempt changes the count alone: said once.
    const state = notice.split(/[….]/)[0]!;
    if (same && state && state !== connection) announce(state === "Reconnecting" ? "Connection lost. Reconnecting." : notice);
    connection = state;
  });
}
