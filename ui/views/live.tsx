/**
 * A running session: what it has said so far, then its events as they come
 * (held by the open session in state/sessions.ts), with the composer to send
 * a message, interrupt the running turn, hand off or end the session.
 */
import { endStatus } from "../state/session-words.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useSignal, type Signal } from "@preact/signals";
import { fail } from "../state/route.ts";
import { TeamStrip } from "../components/team.tsx";
import { addedAt, openSession, openSessions, type LiveEntry, type LiveSession } from "../state/sessions.ts";
import { ContinueOffer } from "../components/continue-offer.tsx";
import { WorktreeOffer } from "../components/worktree-offer.tsx";
import { Composer } from "../components/composer.tsx";
import { StartFacts } from "../components/common.tsx";
import { callRow, ExchangeItem, itemRow, resultsInCards, UsageRow, Who } from "../components/exchange.tsx";
import { elapsed, groupTurns, Thinking, Turns, type Row } from "../components/turns.tsx";
import { Markdown } from "../components/markdown.tsx";
import { PermissionPrompt } from "../components/permission-prompt.tsx";
import { BudgetPrompt } from "../components/budget-prompt.tsx";
import { ToolCard, useDetailsKey, type ToolResult } from "../components/tool-card.tsx";
import { DraftingChoices, HandoffPanel, HandoffStarted } from "../components/handoff.tsx";
import { DialogModal, Toasts } from "../components/dialog.tsx";
import { drawerOpen, drawerTab } from "../state/drawer.ts";
import { contextShare, contextWarns, contextWords, tokenWords, usageWords, type Context } from "../state/working-line.ts";
import { useLastContext } from "../components/context-meter.tsx";
import { notVerifiedMark, VerificationFoot } from "../components/checks.tsx";
import { GoalReview, RunBar } from "../components/studio.tsx";
import { WorkflowGate } from "../components/workflow-gate.tsx";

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

/** An open session, rendered: its head, the Exchange (the only part that scrolls) and its footer (milestone six). */
export function Live({ session }: { session: LiveSession }) {
  const ended = session.ended.value;
  const continuedIn = session.continuedIn.value;
  const ready = session.handoff.value;
  // An extension's dialog waiting (ticket 04): one at a time, the oldest first.
  const dialog = session.dialogs.value[0];
  useDetailsKey();
  /** Jump to latest, while the Exchange has more below than it shows (set by `Log`). A signal, so only the button redraws. */
  const jump = useSignal<(() => void) | undefined>(undefined);
  return (
    <div class="live-layout">
      <SessionHead session={session} ended={ended} />
      <RunBar session={session} />
      <Log session={session} jump={jump} />
      <div class="live-foot">
        <TeamStrip session={session} />
        <div class="foot-line">
          {session.running && <WorkingLine session={session} />}
          <VerificationFoot view={session.verdict.value} session={session} />
          <JumpLatest jump={jump} busy={session.busy.value} />
          {/* Only once there is a card to open. */}
          {hasCards(session.entries.value) && (
            <span class="foot-hint">
              <kbd>Ctrl</kbd>+<kbd>O</kbd> details
            </span>
          )}
        </div>
        {/* Milestone thirteen: a workflow gate waiting for the developer's approval. */}
        {session.running && session.gate.value && (
          <WorkflowGate gate={session.gate.value} busy={session.busy.value} answer={(decision) => session.answerGate(session.gate.value!.stage, decision)} />
        )}
        {session.running && <Composer session={session} />}
        {!session.running && !continuedIn && <ContinueOffer id={session.id} endReason={session.endReason} />}
        {/* A session started in a worktree: its removal, or what is left in it (ticket 07). */}
        {!session.running && session.endReason !== undefined && session.start?.worktree && <WorktreeOffer id={session.id} />}
        {/* Where the Handoff panel goes once the Handoff is ready; it stays after the session ends. */}
        <div id="handoff">
          {!session.running && session.draft.value && (
            <label class="unsent-draft">Unsent draft<textarea readOnly value={session.draft.value} /></label>
          )}
          {ready && (continuedIn
            ? <HandoffStarted handoff={{ ...ready.handoff, startedSessionId: continuedIn.id }} />
            : <HandoffPanel ready={ready} reveal />)}
        </div>
      </div>
      {dialog && <DialogModal key={dialog.dialogId} dialog={dialog} answer={(answer) => session.answerDialog(dialog.dialogId, answer)} />}
      <Toasts toasts={session.toasts.value} dismiss={(id) => session.dismissToast(id)} />
    </div>
  );
}

/** Jump to latest, in the footer: not over the Exchange, where it covered the text under it (critique live#3). */
function JumpLatest({ jump, busy }: { jump: Signal<(() => void) | undefined>; busy: boolean }) {
  const go = jump.value;
  if (!go) return null;
  return (
    <button type="button" class="jump-latest" onClick={go}>
      {busy ? "Jump to latest · running" : "Jump to latest"}
    </button>
  );
}

/** Whether the Exchange holds a tool card (live or recorded): what Ctrl+O opens. */
const hasCards = (entries: readonly LiveEntry[]) => entries.some((entry) => entry.kind === "tool" || (entry.kind === "exchange" && entry.item?.kind === "tool_call"));

/** A folder cut from the left when long, so its last parts, the ones that tell it apart, stay. */
export function shortFolder(path: string, max = 40): string {
  return path.length <= max ? path : `…${path.slice(path.length - max + 1)}`;
}

/**
 * The session's head, one line: `Session <id> · <model> · <folder>`, with Hand off and End
 * session at its right. The start's facts (project files, permission level, extensions) are
 * behind Session details; yolo stays said on the line, as it must be said loudly.
 */
function SessionHead({ session, ended }: { session: LiveSession; ended: string | undefined }) {
  const s = session.session;
  const yolo = session.start?.permissionLevel === "yolo";
  const folder = s.cwd ?? "?";
  const worktree = session.start?.worktree;
  const status = ended === undefined ? (s.status === "running" ? undefined : s.status) : endStatus(ended);
  return (
    <div class="session-head">
      <div class="head-line">
        <h2>{`Session ${s.id}`}</h2>
        {/* The header's facts: the status is kept up to date as the session ends. */}
        <span class="facts" title={`${s.provider ?? "?"}, ${s.model ?? "?"} in ${folder}`}>
          {` · ${s.model ?? "?"} · `}
          <span class="folder">{shortFolder(folder)}</span>
          {worktree && <span class="branch" title={`worktree of ${worktree.repo}`}>{` · ${worktree.branch}`}</span>}
          {status && ` · ${status}`}
        </span>
        {yolo && <span class="yolo-badge">yolo</span>}
        {session.start && (
          <details class="head-details">
            {/* Not "Details": the tab bar's Details opens the drawer, a different thing. */}
            <summary>Session details</summary>
            <div class="head-details-body">
              <p class="start-facts">{`${s.provider ?? "?"}, ${s.model ?? "?"} in ${folder}`}</p>
              <StartFacts start={session.start} />
            </div>
          </details>
        )}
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
          <EndSession session={session} />
        </div>
      )}
    </div>
  );
}

/**
 * End session, asked in place: the first press turns it into "End session? Yes No" (no browser
 * confirm: the app runs in a webview), as the sidebar's Delete does. The focus follows the control.
 */
function EndSession({ session }: { session: LiveSession }) {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (pressed.current) (asking ? yes : button).current?.focus();
  }, [asking]);
  const ask = (now: boolean) => {
    pressed.current = true;
    setAsking(now);
  };
  if (!asking) {
    return (
      <button ref={button} type="button" class="danger" onClick={() => ask(true)}>
        End session
      </button>
    );
  }
  return (
    <span class="end-confirm" role="group" aria-label="End session?" onKeyDown={(event) => event.key === "Escape" && ask(false)}>
      End session?
      <button
        ref={yes}
        type="button"
        class="danger"
        onClick={() => {
          setAsking(false);
          void session.end();
        }}
      >
        Yes
      </button>
      <button type="button" onClick={() => ask(false)}>
        No
      </button>
    </span>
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

/** About one line of the Exchange, in px: the room kept above a message moved to the top, and the slack before "Jump to latest" shows. */
const LINE = 24;

/**
 * The developer's own scrolls of the Exchange, up (reading back) and down (chasing), for the
 * 30-minute session (spec section 10): `window.qmScrolls`. Scrolls the page makes (on send,
 * on opening, Jump to latest) are not counted. A run of scroll events with no pause of
 * `GESTURE_MS` is one scroll.
 */
const scrolls = ((globalThis as any).qmScrolls ??= { up: 0, down: 0 }) as { up: number; down: number };
const GESTURE_MS = 300;

/** Where the Exchange's content ends, in px below the Exchange's visible bottom (negative when it ends above it). */
function endBelow(scroller: HTMLElement, content: HTMLElement): number {
  return content.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
}

/** The last turn's section: the one a message just sent starts. */
const lastTurn = (content: HTMLElement) => content.querySelector<HTMLElement>(":scope > .turn:last-of-type");

/**
 * The Exchange (milestone six): it moves only when the developer moves it, with three
 * exceptions made once each: a message sent from this page goes to the top; a session
 * opened shows its end; Jump to latest goes to the end. Output arriving never moves it.
 */
function Log({ session, jump }: { session: LiveSession; jump: Signal<(() => void) | undefined> }) {
  const entries = session.entries.value;
  const busy = session.busy.value;
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  /**
   * Whether there is more below than shows: the Exchange's foot fades (live#12) and Jump to latest is
   * offered in the footer. Set on the element and the signal, not as state: the Exchange is not redrawn for it.
   */
  const below = useRef(false);
  const setBelow = (now: boolean) => {
    if (below.current === now) return;
    below.current = now;
    pane.current?.classList.toggle("more-below", now);
    jump.value = now ? toEnd : undefined;
  };
  // Jump to latest: the end, once, smoothly.
  const toEnd = () => {
    const element = scroller.current;
    const inner = content.current;
    if (element && inner) scrollTo(element.scrollTop + endBelow(element, inner) + LINE, true);
  };
  useEffect(() => () => void (jump.value = undefined), []);
  /** When the page last scrolled the Exchange itself: scroll events until then are not the developer's. */
  const ours = useRef(0);

  /** Scroll to `top`, as the page (not counted as the developer's). */
  const scrollTo = (top: number, smooth = false) => {
    const element = scroller.current;
    if (!element) return;
    ours.current = Date.now() + (smooth ? 400 : 50);
    element.scrollTo({ top, behavior: smooth ? "smooth" : "instant" });
  };

  /**
   * The spacer: tall enough for the last turn to sit at the top, and no taller, so the newest
   * message can reach the top while what is below it is short. Then whether to offer Jump to latest.
   */
  const fit = () => {
    const element = scroller.current;
    const inner = content.current;
    if (!element || !inner || !spacer.current) return;
    const turn = lastTurn(inner);
    const turnHeight = turn ? inner.getBoundingClientRect().bottom - turn.getBoundingClientRect().top : 0;
    spacer.current.style.height = `${Math.max(0, Math.ceil(element.clientHeight - turnHeight - LINE / 2) + 1)}px`;
    setBelow(endBelow(element, inner) > LINE);
  };

  // Opening the tab: where it was when last shown; else the last turn at the top if it fits, else the end.
  useLayoutEffect(() => {
    const element = scroller.current;
    const inner = content.current;
    if (!element || !inner) return;
    fit();
    if (session.scrollTop !== undefined) return scrollTo(session.scrollTop);
    const turn = lastTurn(inner);
    if (!turn) return;
    const top = element.scrollTop + turn.getBoundingClientRect().top - element.getBoundingClientRect().top - LINE / 2;
    const end = element.scrollTop + endBelow(element, inner) + LINE;
    scrollTo(turn.getBoundingClientRect().bottom - turn.getBoundingClientRect().top <= element.clientHeight - LINE ? top : end);
  }, []);

  // As the content or the Exchange's height changes: the spacer and Jump to latest. Never a scroll.
  useEffect(() => {
    const element = scroller.current;
    const inner = content.current;
    if (!element || !inner) return;
    const observer = new ResizeObserver(() => fit());
    observer.observe(element);
    observer.observe(inner);
    let last = element.scrollTop;
    let quietUntil = 0;
    const onScroll = () => {
      session.scrollTop = element.scrollTop;
      setBelow(endBelow(element, inner) > LINE);
      const now = Date.now();
      const moved = element.scrollTop - last;
      last = element.scrollTop;
      if (now <= ours.current || moved === 0) return;
      // One gesture is one scroll, counted by the way it went.
      if (now > quietUntil) moved < 0 ? scrolls.up++ : scrolls.down++;
      quietUntil = now + GESTURE_MS;
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [session]);

  // A message sent from this page: its turn's top at the Exchange's top, once.
  const sent = session.sent.value;
  const seen = useRef(sent);
  useLayoutEffect(() => {
    if (sent === seen.current) return;
    seen.current = sent;
    const element = scroller.current;
    const inner = content.current;
    const turn = inner && lastTurn(inner);
    if (!element || !turn) return;
    fit();
    scrollTo(Math.ceil(element.scrollTop + turn.getBoundingClientRect().top - element.getBoundingClientRect().top - LINE / 2));
  }, [sent]);

  const { results, runs, pending } = useCalls(session);
  const rows = entries.map((entry, n) => {
    const row = rowOf(entry, <Entry key={keyOf(entry)} session={session} entry={entry} results={results} running={runs(entry, n)} />);
    const waits = pending(entry, n);
    return waits ? { ...row, pending: waits } : row;
  });

  // A turn that ends folds its work away (turns.tsx). When the developer is at or past its answer,
  // the answer stays where it was on screen; otherwise the fold is below what they read, and nothing moves.
  const turns = groupTurns(rows);
  const lastFinished = !busy || Boolean(turns.at(-1)?.rows.some((row) => row.ends));
  const before = useRef<number | undefined>(undefined);
  const wasFinished = useRef(lastFinished);
  if (lastFinished && !wasFinished.current && scroller.current && content.current) {
    const turn = lastTurn(content.current);
    const view = scroller.current.getBoundingClientRect();
    // The developer's message still on screen: everything folded is below it, and nothing needs to move.
    const message = turn?.querySelector<HTMLElement>(".item.user")?.getBoundingClientRect().top;
    const answer = turn?.querySelector<HTMLElement>(".item.reply:last-of-type")?.getBoundingClientRect().top;
    const reading = message === undefined || message < view.top;
    before.current = reading && answer !== undefined && answer < view.bottom ? answer - view.top : undefined;
  }
  useLayoutEffect(() => {
    const was = wasFinished.current;
    wasFinished.current = lastFinished;
    const element = scroller.current;
    const inner = content.current;
    if (!lastFinished || was || !element || !inner) return;
    fit();
    const at = before.current;
    before.current = undefined;
    const answer = lastTurn(inner)?.querySelector<HTMLElement>(".item.reply:last-of-type");
    if (at === undefined || !answer) return;
    const now = answer.getBoundingClientRect().top - element.getBoundingClientRect().top;
    if (now !== at) scrollTo(element.scrollTop + now - at);
  }, [lastFinished]);

  return (
    <div class="exchange-pane" ref={pane}>
      <div id="live" ref={scroller}>
        <div class="exchange-content" ref={content}>
          <Turns rows={rows} running={busy} mark={notVerifiedMark(session.verdict.value)} />
        </div>
        <div class="exchange-spacer" ref={spacer} aria-hidden="true" />
      </div>
    </div>
  );
}

/**
 * The calls of the running turn: the results shown in their cards, the calls running now, and
 * what the turn waits on at an entry. A call with no result yet is running, unless its permission
 * prompt is still unanswered. Only the last turn counts: an older call left without a result never ran.
 */
function indexCalls(entries: readonly LiveEntry[]) {
  // A tool call's result shows in its card, whether the call was recorded before the page opened or made since.
  const results = resultsInCards(entries.map((entry) => (entry.kind === "exchange" ? entry.item : entry.kind === "tool" ? { kind: "tool_call", toolCallId: entry.toolCallId } : undefined)));
  const turnStart = entries.findLastIndex((entry) => rowOf(entry, null).role === "developer");
  const prompts = entries.filter(entry => entry.kind === "prompt");
  return { results, turnStart, prompts };
}

// A streamed delta only changes signals inside the same entries. Do not scan
// the whole transcript for each token or timer tick. Prompts remain reactive.
function useCalls(session: LiveSession) {
  const entries = session.entries.value;
  const busy = session.busy.value;
  const { results, turnStart, prompts } = useMemo(() => indexCalls(entries), [entries]);
  const asking = new Set(prompts.flatMap(entry => entry.waiting.value ? [entry.prompt.toolCallId] : []));
  const callOf = (entry: LiveEntry) =>
    entry.kind === "tool" ? entry : entry.kind === "exchange" && entry.item?.kind === "tool_call" ? (entry.item as { toolCallId: string; name: string }) : undefined;
  const runs = (entry: LiveEntry, n: number) => {
    const call = callOf(entry);
    return busy && n > turnStart && call !== undefined && !results.has(call.toolCallId) && !asking.has(call.toolCallId);
  };
  const pending = (entry: LiveEntry, n: number): string | undefined => {
    if (runs(entry, n)) return `running ${callOf(entry)!.name}`;
    if (busy && entry.kind === "prompt" && entry.waiting.value) return "waiting for your answer";
    return undefined;
  };
  return { results, runs, pending, turnStart };
}

/**
 * The Working Line (milestone six), in the footer: while a turn runs, how long it has run, what it
 * waits on, its tokens so far and how full the context is (`Working 3m 12s · running shell for 42s ·
 * 18.4k tokens · context 41%`); after it, the same for the last turn, dimmed. The context opens Usage.
 * It is the footer's one context figure (critique live#5): a session opened after its last turn,
 * with no turn's figures on this page, shows the context alone, from the session's report.
 */
function WorkingLine({ session }: { session: LiveSession }) {
  const busy = session.busy.value;
  const entries = session.entries.value;
  const progress = session.progress.value;
  const lastMs = session.lastTurnMs.value;
  const { pending, turnStart } = useCalls(session);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const reported = useLastContext(session);
  // With no turn running, against the window the next message goes with (a switch applies from it).
  const limit = session.modelChoice.value?.contextLimit?.tokens;
  const context: Context | undefined = busy ? progress?.context : progress?.context ? { ...progress.context, ...(limit ? { limit } : {}) } : reported;
  const contextButton = (words: string) =>
    context && (
      <button
        type="button"
        class={`context-figure${contextWarns(context) ? " warn" : ""}`}
        title={`Context: ${context.tokens.toLocaleString()} tokens${context.limit ? ` of ${context.limit.toLocaleString()}` : ""}. Opens Usage.`}
        onClick={() => {
          drawerTab.value = "usage";
          drawerOpen.value = true;
        }}
      >
        {contextShare(context) !== null && <span class="bar" style={{ "--share": contextShare(context) }} aria-hidden="true" />}
        {words}
      </button>
    );
  if (!busy && (lastMs === undefined || !progress)) {
    if (!context) return null;
    const words = contextWords(context);
    return <div class="working-line last">{contextButton(words.charAt(0).toUpperCase() + words.slice(1))}</div>;
  }
  const figures = progress && (
    <>
      {` · ${tokenWords(progress)}`}
      {context && (
        <>
          {" · "}
          {contextButton(contextWords(context))}
        </>
      )}
    </>
  );
  if (!busy) return <div class="working-line last">{`Last turn ${elapsed(lastMs!)}`}{figures}</div>;
  const timeOf = (entry: LiveEntry | undefined) => (entry ? rowOf(entry, null).time : undefined);
  const start = session.turnStartedAt ?? timeOf(entries[turnStart]) ?? timeOf(entries.find((entry) => timeOf(entry) !== undefined));
  let waits: { what: string; since?: number } | undefined;
  for (let n = entries.length - 1; n > turnStart && !waits; n--) {
    const what = pending(entries[n]!, n);
    if (what) waits = { what, since: timeOf(entries[n]) };
  }
  const doing = waits ? ` · ${waits.what}${waits.since === undefined ? "" : ` for ${elapsed(now - waits.since)}`}` : "";
  return (
    <div class="working-line" aria-live="off">
      <strong class="activity">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true">
          <path d="M12 2v4 M12 18v4 M2 12h4 M18 12h4" />
          <path d="M5 5l3 3 M16 16l3 3 M5 19l3-3 M16 8l3-3" opacity=".55" />
        </svg>{`Working ${start === undefined ? "" : elapsed(now - start)}`}</strong>{doing}
      {figures}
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
      return { key, role: "work", ...callRow({ name: entry.name, arguments: entry.arguments }), callId: entry.toolCallId, node, ...time };
    case "thinking":
      return { key, role: "work", thought: true, node, ...time };
    case "line":
      // The session's end stands between turns, as the record's does; the turn's usage line closes it; a warning or failure stays shown.
      if (entry.cls.includes("ended")) return { key, role: "apart", node, ...time };
      // The checks' lines (milestone nine) stand between turns, as their results do.
      if (entry.cls.includes("checks")) return { key, role: "apart", node, ...time };
      if (entry.cls.includes("usage")) return { key, role: "work", ends: true, node, ...time };
      // A budget reached, raised or stopped at (milestone twelve, ticket 03) stays shown, as a warning does.
      if (entry.cls.includes("budget")) return { key, role: "keep", node, ...time };
      return { key, role: /warning|failure/.test(entry.cls) ? "keep" : "work", node, ...time };
    case "prompt":
    case "budget":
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
      // A `delegate` card lists its workers itself (components/workers.tsx), each cancellable while it runs.
      return <ExchangeItem item={entry.item} results={results} live={entry.item?.kind === "tool_call" ? session.outputs.value.get(entry.item.toolCallId) : undefined} />;
    case "reply":
      return (
        <div class="item reply">
          <Who text="model" />
          {entry.goalReview && !entry.streaming.value ? <GoalReview text={entry.text.value} /> : <Markdown text={entry.text.value} streaming={entry.streaming.value} />}
        </div>
      );
    case "thinking":
      return <Thinking text={entry.text.value} ms={entry.ms.value} since={entry.since} />;
    case "tool":
      return <ToolCard name={entry.name} args={entry.arguments} previous={entry.previous} result={results.get(entry.toolCallId)} running={running} live={session.outputs.value.get(entry.toolCallId)} callId={entry.toolCallId} />;
    case "line":
      if (entry.usage) return <UsageRow words={usageWords(entry.usage.tokens, entry.usage.cost)} full={entry.text} />;
      return (
        <div class={`item ${entry.cls}`}>
          <pre>{entry.text}</pre>
        </div>
      );
    case "prompt":
      return <PermissionPrompt prompt={entry.prompt} waiting={entry.waiting.value} answer={(answer, prefix) => session.answer(entry.prompt.toolCallId, answer, prefix)} />;
    case "budget":
      return <BudgetPrompt question={entry.question} waiting={entry.waiting.value} answer={(answer) => session.answerBudget(answer)} />;
    case "choices":
      return <DraftingChoices session={session} reason={entry.reason} error={entry.error} />;
  }
}
