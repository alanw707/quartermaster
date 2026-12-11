/**
 * A running session: what it has said so far, then its events as they come
 * (held by the open session in state/sessions.ts), with the composer to send
 * a message, interrupt the running turn, hand off or end the session.
 */
import { useEffect, useRef } from "preact/hooks";
import { fail, go } from "../state/route.ts";
import { addedAt, openSession, openSessions, type LiveEntry, type LiveSession } from "../state/sessions.ts";
import { ContinueOffer } from "../components/continue-offer.tsx";
import { Composer } from "../components/composer.tsx";
import { Field, ProblemLine, StartFacts } from "../components/common.tsx";
import { ExchangeItem, itemRow, resultsInCards } from "../components/exchange.tsx";
import { Thinking, Turns, type Row } from "../components/turns.tsx";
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

/** How close to the bottom (px) the view must be for the log to keep following it. */
const FOLLOW_WITHIN = 80;

function Log({ session }: { session: LiveSession }) {
  const entries = session.entries.value;
  const log = useRef<HTMLDivElement>(null);
  // The log follows its end as it grows (a new entry, or a reply streaming in), but only
  // while the view is at or near the bottom: scrolled up to read, it stays put.
  useEffect(() => {
    const element = log.current;
    const view = element?.closest<HTMLElement>("#view");
    if (!element || !view) return;
    const near = () => view.scrollHeight - view.scrollTop - view.clientHeight <= FOLLOW_WITHIN;
    let following = near();
    let top = view.scrollTop;
    // Only a move up stops the following. A scroll event can arrive after new text has landed
    // and before the view has caught up with it; the distance from the bottom is then large
    // though nobody scrolled, so distance alone would read it as "scrolled up to read".
    const onScroll = () => {
      if (near()) following = true;
      else if (view.scrollTop < top) following = false;
      top = view.scrollTop;
    };
    const onGrow = () => {
      if (!following) return;
      view.scrollTop = view.scrollHeight;
      top = view.scrollTop;
    };
    view.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(onGrow);
    observer.observe(element);
    return () => {
      view.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, []);
  // A tool call's result shows in its card, whether the call was recorded before the page opened or made since.
  const results = resultsInCards(entries.map((entry) => (entry.kind === "exchange" ? entry.item : entry.kind === "tool" ? { kind: "tool_call", toolCallId: entry.toolCallId } : undefined)));
  // What the running turn waits on: a call with no result yet is running, unless its permission
  // prompt is still unanswered. Only the last turn counts: an older call left without a result never ran.
  const busy = session.busy.value;
  const asking = new Set(entries.flatMap((entry) => (entry.kind === "prompt" && entry.waiting.value ? [entry.prompt.toolCallId] : [])));
  const turnStart = entries.findLastIndex((entry) => rowOf(entry, null).role === "developer");
  const callOf = (entry: LiveEntry) =>
    entry.kind === "tool" ? entry : entry.kind === "exchange" && entry.item?.kind === "tool_call" ? (entry.item as { toolCallId: string; name: string }) : undefined;
  const runs = (entry: LiveEntry, n: number) => {
    const call = callOf(entry);
    return busy && n > turnStart && call !== undefined && !results.has(call.toolCallId) && !asking.has(call.toolCallId);
  };
  const rows = entries.map((entry, n) => {
    const running = runs(entry, n);
    const row = rowOf(entry, <Entry key={keyOf(entry)} session={session} entry={entry} results={results} running={running} />);
    if (running) return { ...row, pending: `running ${callOf(entry)!.name}` };
    if (busy && entry.kind === "prompt" && entry.waiting.value) return { ...row, pending: "waiting for your answer" };
    return row;
  });
  return (
    <div id="live" ref={log}>
      <Turns rows={rows} running={session.busy.value} />
    </div>
  );
}

/** What a live entry is to its turn (turns.tsx): a recorded item as the record says, the rest by kind; timed as it arrived. */
function rowOf(entry: LiveEntry, node: preact.ComponentChildren): Row {
  const key = keyOf(entry);
  const arrived = addedAt.get(entry);
  if (entry.kind === "exchange") {
    const row = itemRow(entry.item, key, node);
    return row.time === undefined && arrived !== undefined ? { ...row, time: arrived } : row;
  }
  const time = arrived !== undefined ? { time: arrived } : {};
  switch (entry.kind) {
    case "reply":
      return { key, role: "reply", node, ...time };
    case "tool":
      return { key, role: "work", tool: true, node, ...time };
    case "thinking":
      return { key, role: "work", thought: true, node, ...time };
    case "line":
      // The session's end stands between turns, as the record's does; the turn's usage line closes it; a warning or failure stays shown.
      if (entry.cls.includes("ended")) return { key, role: "apart", node, ...time };
      if (entry.cls.includes("usage")) return { key, role: "work", ends: true, node, ...time };
      return { key, role: /warning|failure/.test(entry.cls) ? "keep" : "work", node, ...time };
    case "prompt":
      // A prompt still waiting for its answer is never folded away.
      return { key, role: entry.waiting.value ? "keep" : "work", node, ...time };
    case "choices":
      return { key, role: "keep", node, ...time };
    default:
      return { key, role: "work", node, ...time };
  }
}

function Entry({ session, entry, results, running }: { session: LiveSession; entry: LiveEntry; results: ReadonlyMap<string, ToolResult>; running: boolean }) {
  switch (entry.kind) {
    case "exchange":
      return <ExchangeItem item={entry.item} results={results} live={entry.item?.kind === "tool_call" ? session.outputs.value.get(entry.item.toolCallId) : undefined} />;
    case "reply":
      return (
        <div class="item reply">
          <div class="who">model</div>
          <Markdown text={entry.text.value} />
        </div>
      );
    case "thinking":
      return <Thinking text={entry.text.value} ms={entry.ms.value} since={entry.since} />;
    case "tool":
      return <ToolCard name={entry.name} args={entry.arguments} previous={entry.previous} result={results.get(entry.toolCallId)} running={running} live={session.outputs.value.get(entry.toolCallId)} />;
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
