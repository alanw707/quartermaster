/**
 * A running session: what it has said so far, then its events as they come
 * (held by the open session in state/sessions.ts), with the composer to send
 * a message, interrupt the running turn, hand off or end the session.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { fail, go } from "../state/route.ts";
import { closeSession, openSession, type LiveEntry, type LiveSession } from "../state/sessions.ts";
import { Field, ProblemLine } from "../components/common.tsx";
import { ExchangeItem, resultsInCards } from "../components/exchange.tsx";
import { Markdown } from "../components/markdown.tsx";
import { PermissionPrompt } from "../components/permission-prompt.tsx";
import { ToolCard, type ToolResult } from "../components/tool-card.tsx";
import { DraftingChoices, HandoffPanel } from "../components/handoff.tsx";

/**
 * The live view of session `id`. The session is opened as the view mounts and
 * closed (its stream disconnected) as it unmounts.
 */
export function LiveView({ id }: { id: string }) {
  const [session, setSession] = useState<LiveSession>();
  useEffect(() => {
    let opened: LiveSession | undefined;
    let current = true;
    openSession(id).then(
      (s) => {
        opened = s;
        if (current) setSession(s);
        else closeSession(s);
      },
      (error) => current && fail(error),
    );
    return () => {
      current = false;
      if (opened) closeSession(opened);
    };
  }, [id]);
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
  return (
    <>
      <h2>{`Session ${s.id}`}</h2>
      {/* The header's facts: the status is kept up to date as the session ends. */}
      <p class="facts">{`${s.provider ?? "?"}, ${s.model ?? "?"} in ${s.cwd ?? "?"}, ${ended === undefined ? s.status : `ended (${ended})`}`}</p>
      <Log session={session} />
      {session.running && <Composer session={session} />}
      {/* Where the Handoff panel goes once the Handoff is ready; it stays after the session ends. */}
      <div id="handoff">
        {ready && <HandoffPanel ready={ready} reveal />}
      </div>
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
      return <PermissionPrompt prompt={entry.prompt} waiting={entry.waiting.value} answer={(answer) => void session.answer(entry.prompt.toolCallId, answer)} />;
    case "choices":
      return <DraftingChoices session={session} reason={entry.reason} error={entry.error} />;
  }
}

function Composer({ session }: { session: LiveSession }) {
  const busy = session.busy.value;
  return (
    <form
      id="composer"
      onSubmit={(event) => {
        event.preventDefault();
        void session.send();
      }}
    >
      <Field label="Message">
        <textarea name="text" rows={3} cols={80} value={session.draft.value} onInput={(event) => (session.draft.value = event.currentTarget.value)} />
      </Field>
      <p>
        <button type="submit" disabled={busy}>
          Send
        </button>{" "}
        <button type="button" disabled={!busy} onClick={() => void session.interrupt()}>
          Interrupt
        </button>{" "}
        <button type="button" disabled={busy} onClick={() => void session.handOff()}>
          Hand off
        </button>{" "}
        <button type="button" onClick={() => void session.end()}>
          End session
        </button>
      </p>
      <ProblemLine problem={session.problem} />
    </form>
  );
}
