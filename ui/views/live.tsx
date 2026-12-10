/**
 * A running session: what it has said so far, then its events as they come
 * (held by the open session in state/sessions.ts), with the composer to send
 * a message, interrupt the running turn, hand off or end the session.
 */
import { useEffect, useRef } from "preact/hooks";
import { fail, go } from "../state/route.ts";
import { openSession, openSessions, type LiveEntry, type LiveSession } from "../state/sessions.ts";
import { ContinueOffer } from "../components/continue-offer.tsx";
import { Composer } from "../components/composer.tsx";
import { Field, ProblemLine, StartFacts } from "../components/common.tsx";
import { ExchangeItem, resultsInCards } from "../components/exchange.tsx";
import { Markdown } from "../components/markdown.tsx";
import { PermissionPrompt } from "../components/permission-prompt.tsx";
import { ToolCard, type ToolResult } from "../components/tool-card.tsx";
import { DraftingChoices, HandoffPanel } from "../components/handoff.tsx";
import { DialogModal, Toasts } from "../components/dialog.tsx";

/**
 * The tab of session `id`: the session is opened (its tab added) the first
 * time it is shown, and stays open, its stream connected, when another view
 * is shown, until its tab is closed (`closeTab`). A session reopened in place
 * (continued) is shown as soon as it is.
 */
export function LiveView({ id }: { id: string }) {
  useEffect(() => {
    let current = true;
    openSession(id).catch((error) => current && fail(error));
    return () => {
      current = false;
    };
  }, [id]);
  const session = openSessions.value.get(id);
  return session ? <Live session={session} /> : null;
}

/** An open session, rendered: ticket 08 renders one per tab. */
export function Live({ session }: { session: LiveSession }) {
  const s = session.session;
  const ended = session.ended.value;
  const continuedIn = session.continuedIn.value;
  // Auto-continue started the next session from this one's Handoff: follow it.
  useEffect(() => {
    if (continuedIn) go({ view: "live", id: continuedIn });
  }, [continuedIn]);
  const ready = session.handoff.value;
  // An extension's dialog waiting (ticket 04): one at a time, the oldest first.
  const dialog = session.dialogs.value[0];
  return (
    <>
      <div class="session-head">
        <div>
          <h2>{`Session ${s.id}`}</h2>
          {/* The header's facts: the status is kept up to date as the session ends. */}
          <p class="facts">{`${s.provider ?? "?"}, ${s.model ?? "?"} in ${s.cwd ?? "?"}, ${ended === undefined ? s.status : `ended (${ended})`}`}</p>
          <StartFacts start={session.start} />
        </div>
        {/* What is done to the session as a whole, apart from the message being written. */}
        {session.running && (
          <div class="session-actions">
            <button
              type="button"
              disabled={session.busy.value}
              title={session.busy.value ? "Available when the turn ends" : "Draft a Handoff and start the next session from it"}
              onClick={() => void session.handOff()}
            >
              Hand off
            </button>
            <button type="button" class="danger" onClick={() => void session.end()}>
              End session
            </button>
          </div>
        )}
      </div>
      <Log session={session} />
      {session.running && <Composer session={session} />}
      {!session.running && <ContinueOffer id={s.id} endReason={session.endReason} />}
      {/* Where the Handoff panel goes once the Handoff is ready; it stays after the session ends. */}
      <div id="handoff">
        {ready && <HandoffPanel ready={ready} reveal />}
      </div>
      {dialog && <DialogModal key={dialog.dialogId} dialog={dialog} answer={(answer) => session.answerDialog(dialog.dialogId, answer)} />}
      <Toasts toasts={session.toasts.value} dismiss={(id) => session.dismissToast(id)} />
    </>
  );
}

/** Stable keys for entries, so an entry removed from the middle does not shift the rest. */
const keys = new WeakMap<LiveEntry, number>();
let nextKey = 0;
const keyOf = (entry: LiveEntry) => {
  let key = keys.get(entry);
  if (key === undefined) keys.set(entry, (key = nextKey++));
  return key;
};

function Log({ session }: { session: LiveSession }) {
  const entries = session.entries.value;
  const log = useRef<HTMLDivElement>(null);
  const shown = useRef(entries.length);
  // Each entry added scrolls into view, as the log grows.
  useEffect(() => {
    if (entries.length > shown.current) log.current?.lastElementChild?.scrollIntoView({ block: "end" });
    shown.current = entries.length;
  }, [entries]);
  // A tool call's result shows in its card, whether the call was recorded before the page opened or made since.
  const results = resultsInCards(entries.map((entry) => (entry.kind === "exchange" ? entry.item : entry.kind === "tool" ? { kind: "tool_call", toolCallId: entry.toolCallId } : undefined)));
  return (
    <div id="live" ref={log}>
      {entries.map((entry) => (
        <Entry key={keyOf(entry)} session={session} entry={entry} results={results} />
      ))}
    </div>
  );
}

function Entry({ session, entry, results }: { session: LiveSession; entry: LiveEntry; results: ReadonlyMap<string, ToolResult> }) {
  switch (entry.kind) {
    case "exchange":
      return <ExchangeItem item={entry.item} results={results} />;
    case "reply":
      return (
        <div class="item reply">
          <div class="who">model</div>
          <Markdown text={entry.text.value} />
        </div>
      );
    case "tool":
      return <ToolCard name={entry.name} args={entry.arguments} previous={entry.previous} result={results.get(entry.toolCallId)} />;
    case "line":
      return (
        <div class={`item ${entry.cls}`}>
          <pre>{entry.text}</pre>
        </div>
      );
    case "prompt":
      return <PermissionPrompt prompt={entry.prompt} waiting={entry.waiting.value} answer={(answer, prefix) => session.answer(entry.prompt.toolCallId, answer, prefix)} />;
    case "choices":
      return <DraftingChoices session={session} reason={entry.reason} error={entry.error} />;
  }
}
