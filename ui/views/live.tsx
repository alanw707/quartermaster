/**
 * A running session: what it has said so far, then its events as they come
 * (held by the open session in state/sessions.ts), with the composer to send
 * a message, interrupt the running turn, hand off or end the session.
 */
import { EarlierMessages } from "../components/history.tsx";
import { endStatus } from "../state/session-words.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useSignal, type Signal } from "@preact/signals";
import { fail, go } from "../state/route.ts";
import { ActivityCard } from "../components/team.tsx";
import { addedAt, openSession, openSessions, type LiveEntry, type LiveSession } from "../state/sessions.ts";
import { memo } from "../memo.ts";
import { ContinueOffer } from "../components/continue-offer.tsx";
import { WorktreeOffer } from "../components/worktree-offer.tsx";
import { Composer } from "../components/composer.tsx";
import { StartFacts } from "../components/common.tsx";
import { callRow, ChatCallIndex, ExchangeItem, itemRole, itemRow, jobRow, UsageRow, Who } from "../components/exchange.tsx";
import { elapsed, Thinking, Turns, type Row } from "../components/turns.tsx";
import { ReplyText } from "../components/reply-text.tsx";
import { PermissionPrompt } from "../components/permission-prompt.tsx";
import { BudgetPrompt } from "../components/budget-prompt.tsx";
import { ToolCard, useDetailsKey, type ToolResult } from "../components/tool-card.tsx";
import { DraftingChoices, HandoffPanel, HandoffStarted } from "../components/handoff.tsx";
import { DialogModal, Toasts } from "../components/dialog.tsx";
import { drawerOpen, drawerTab } from "../state/drawer.ts";
import { contextShare, contextWarns, contextWords, tokenWords, usageWords, type Context } from "../state/working-line.ts";
import { useLastContext } from "../components/context-meter.tsx";
import { notVerifiedMark, VerificationFoot } from "../components/checks.tsx";
import { PullFoot } from "../components/pull.tsx";
import { GoalReview, RunBar, SessionStart } from "../components/studio.tsx";
import { sessionName } from "../state/session-list.ts";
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
    <div class="live-layout" data-executing={session.busy.value && !session.awaitingSnapshot.value && !session.asking.value && !session.gate.value && !dialog ? "" : undefined}
      data-tools-open={drawerOpen.value ? "" : undefined}>
      <SessionHead session={session} ended={ended} />
      <RunBar session={session} />
      <div class="live-body">
        <div class="activity-lane" role="region" aria-label="Live activity"><ActivityCard key={session.id} session={session} /></div>
        <Log session={session} jump={jump} />
      </div>
      <div class="live-foot">
        <div class="foot-line">
          {session.refreshing.value ? <span role="status" class="team-status">Continuing your conversation…</span> : session.running && <WorkingLine session={session} />}
          <LiveVerification session={session} />
          <PullFoot session={session} />
          <JumpLatest jump={jump} />
          {/* Only once there is a card to open. */}
          {session.hasCards.value && (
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
          {ready && !session.refreshing.value && !continuedIn?.auto && (continuedIn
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
function JumpLatest({ jump }: { jump: Signal<(() => void) | undefined> }) {
  const go = jump.value;
  // Keep the footer height stable so showing the button cannot move the bottom.
  return (
    <button type="button" class="jump-latest" title="Jump to latest" aria-hidden={go ? undefined : true} style={go ? undefined : { visibility: "hidden" }} onClick={go}>
      <span aria-hidden="true">↓ </span><span class="jump-words">Jump to latest</span>
    </button>
  );
}

/** A folder cut from the left when long, so its last parts, the ones that tell it apart, stay. */
export function shortFolder(path: string, max = 40): string {
  return path.length <= max ? path : `…${path.slice(path.length - max + 1)}`;
}

/**
 * The session's head, one line: `Session <id> · <model> · <folder>`, with Hand off and End
 * session at its right. The start's facts (project files, permission level, extensions) are
 * behind Session details.
 */
function SessionHead({ session, ended }: { session: LiveSession; ended: string | undefined }) {
  const s = session.session;
  const title = sessionName(s.id, s);
  const folder = session.start?.chatOnly ? "Chat only · No project access" : s.cwd ?? "?";
  const worktree = session.start?.worktree;
  const status = ended === undefined ? (s.status === "running" ? undefined : s.status) : endStatus(ended);
  return (
    <div class="session-head">
      <div class="head-line">
        <h2 data-conversation={s.id} title={title}>{title}</h2>
        {/* The header's facts: the status is kept up to date as the session ends. */}
        <span class="facts" title={`${s.provider ?? "?"}, ${s.model ?? "?"} in ${folder}`}>
          {` · ${s.model ?? "?"} · `}
          <span class="folder">{shortFolder(folder)}</span>
          {worktree && <span class="branch" title={`worktree of ${worktree.repo}`}>{` · ${worktree.branch}`}</span>}
          {status && ` · ${status}`}
        </span>
        {session.start && (
          <details class="head-details" onKeyDown={(event) => {
            // Escape closes Session details and gives the focus back to its summary (#111).
            const details = event.currentTarget;
            if (event.key !== "Escape" || !details.open) return;
            event.preventDefault();
            event.stopPropagation();
            details.open = false;
            details.querySelector("summary")?.focus();
          }}>
            {/* Not "Details": the tab bar's Details opens the drawer, a different thing. */}
            <summary title="Model, project and access settings">Session details</summary>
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
          {session.start?.chatOnly ? <button type="button" onClick={() => go({ view: "new", fromChat: s.id })}>Start project work</button> : <button
            type="button"
            disabled={session.busy.value}
            title={session.busy.value ? "Available when the turn ends" : "Draft a Handoff and start the next session from it"}
            onClick={() => void session.handOff()}
          >
            Hand off
          </button>}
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
  // Before the next paint, so a key pressed right after the question appears already reaches it (#111).
  useLayoutEffect(() => {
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
    <span class="end-confirm" role="group" aria-label="End session?" onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      // Not also the composer's or a panel's Escape: this one only takes back the question (#111).
      event.preventDefault();
      event.stopPropagation();
      ask(false);
    }}>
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

/**
 * The developer's own scrolls of the Exchange, up (reading back) and down (chasing), for the
 * 30-minute session (spec section 10): `window.qmScrolls`. Scrolls the page makes (on send,
 * on opening, Jump to latest) are not counted. A run of scroll events with no pause of
 * `GESTURE_MS` is one scroll.
 */
const scrolls = ((globalThis as any).qmScrolls ??= { up: 0, down: 0 }) as { up: number; down: number };
const GESTURE_MS = 300;
/** How long after input that scrolls (a wheel, a key, a touch) a scroll is taken as the developer's. */
const INPUT_MS = 1000;

// Verdict requests complete after the first paint. Subscribe only the footer and
// individual turn marks, so a response never rebuilds the full conversation.
function LiveVerification({ session }: { session: LiveSession }) {
  return <VerificationFoot view={session.verdict.value} session={session} />;
}

type Mark = ReturnType<typeof notVerifiedMark>;
type MarkList = { current: Mark; mounted: Set<Signal<Mark>> };

// A late verdict can add thousands of notes. Apply the newest marks first and
// spread older layout changes over frames. A newer result supersedes the queue.
function useLiveMarks(session: LiveSession) {
  const marks = useMemo<MarkList>(() => ({ current: undefined, mounted: new Set() }), [session]);
  useLayoutEffect(() => {
    let frame = 0;
    const unsubscribe = session.verdict.subscribe(view => {
      cancelAnimationFrame(frame);
      const render = notVerifiedMark(view);
      marks.current = render;
      const pending = Array.from(marks.mounted);
      const flush = () => {
        for (let n = 0; n < 40 && pending.length; n++) pending.pop()!.value = render;
        if (pending.length) frame = requestAnimationFrame(flush);
      };
      flush();
    });
    return () => { unsubscribe(); cancelAnimationFrame(frame); };
  }, [session, marks]);
  return marks;
}

function LiveMark({ marks, rows }: { marks: MarkList; rows: readonly Row[] }) {
  const mark = useSignal<Mark>(marks.current);
  useLayoutEffect(() => {
    marks.mounted.add(mark);
    mark.value = marks.current;
    return () => { marks.mounted.delete(mark); };
  }, [marks, mark]);
  return <>{mark.value?.(rows)}</>;
}

/** Follow streamed output until the reader scrolls back. */
function Log({ session, jump }: { session: LiveSession; jump: Signal<(() => void) | undefined> }) {
  const marks = useLiveMarks(session);
  const entries = session.entries.value;
  const busy = session.busy.value;
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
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
  const position = (element: HTMLElement, top: number) => {
    element.scrollTop = top;
    session.scrollTop = element.scrollTop;
  };
  const toEnd = () => {
    session.followLatest = true;
    const element = scroller.current;
    if (element) position(element, element.scrollHeight);
    setBelow(false);
  };
  useLayoutEffect(() => {
    const element = scroller.current;
    const inner = content.current;
    if (!element || !inner) return;
    const turns = () => inner.querySelectorAll<HTMLElement>(":scope > .turn[data-turn]");
    if (!session.followLatest) position(element, session.scrollTop ?? 0);
    const remaining = () => element.scrollHeight - element.clientHeight - element.scrollTop;
    let quietUntil = 0;
    /**
     * Whether a scroll is the developer's: input that scrolls (a wheel, a touch, keys, the scrollbar held) came
     * just before it. Only such a scroll stops following. The page moves the view too, with no input: the browser
     * clamps the position when the bottom shrinks, and on a busy machine new rows land before that scroll event
     * is dispatched; taken for reading back, it stopped the follow with the newest rows out of sight (0.5.21).
     */
    let inputAt = -Infinity;
    let holding = false;
    const input = () => { inputAt = Date.now(); };
    // Typing in the composer or another field scrolls nothing here.
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable=false])")) input();
    };
    const press = () => { holding = true; input(); };
    const release = () => { if (holding) input(); holding = false; };
    const developers = () => holding || Date.now() - inputAt < INPUT_MS;
    const onScroll = () => {
      const moved = element.scrollTop - (session.scrollTop ?? 0);
      // A scroll event from position() can arrive after the next chunk has grown the content.
      if (!moved) return;
      if (session.followLatest && !developers()) {
        position(element, element.scrollHeight);
        return;
      }
      session.scrollTop = element.scrollTop;
      session.followLatest = remaining() <= 2;
      setBelow(!session.followLatest);
      const now = Date.now();
      if (now > quietUntil) moved < 0 ? scrolls.up++ : scrolls.down++;
      quietUntil = now + GESTURE_MS;
    };
    /**
     * A turn above the view that changes height (its work opened or closed, a late mark) would move the text in view.
     * The page's own scroll anchoring is off (style.css), so the text in view is kept in place here.
     */
    const anchor = (records: readonly ResizeObserverEntry[]) => {
      let shift = 0;
      const top = element.getBoundingClientRect().top;
      for (const record of records) {
        const turn = record.target as HTMLElement;
        if (!turn.dataset.turn) continue;
        const height = record.borderBoxSize?.[0]?.blockSize ?? turn.getBoundingClientRect().height;
        const was = heights.get(turn);
        heights.set(turn, height);
        if (was === undefined || was === height || session.followLatest) continue;
        if (turn.getBoundingClientRect().bottom - (height - was) <= top + 0.5) shift += height - was;
      }
      if (shift) position(element, element.scrollTop + shift);
    };
    const heights = new WeakMap<Element, number>();
    const fit = () => {
      // Layout can observe a user's scroll before the browser dispatches its event.
      onScroll();
      if (session.entries.peek().length && session.followLatest && remaining() > 1) position(element, element.scrollHeight);
      setBelow(session.entries.peek().length > 0 && remaining() > 2);
    };
    // Establish the initial position before distinguishing user and scripted scrolls.
    if (session.entries.peek().length && session.followLatest) position(element, element.scrollHeight);
    fit();
    const observer = new ResizeObserver(records => {
      anchor(records);
      fit();
    });
    observer.observe(element);
    observer.observe(inner);
    turns().forEach(turn => observer.observe(turn));
    // Turns come and go as the session runs (and as an earlier one is continued).
    const added = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof HTMLElement && node.matches(".turn[data-turn]")) {
          observer.observe(node);
        }
      }
    });
    added.observe(inner, { childList: true });
    element.addEventListener("scroll", onScroll, { passive: true });
    const inputs = ["wheel", "touchmove"] as const;
    for (const type of inputs) element.addEventListener(type, input, { passive: true });
    element.ownerDocument.addEventListener("keydown", key, { capture: true });
    element.addEventListener("pointerdown", press, { passive: true });
    element.ownerDocument.addEventListener("pointerup", release, { capture: true });
    element.ownerDocument.addEventListener("pointercancel", release, { capture: true });
    return () => {
      element.removeEventListener("scroll", onScroll);
      for (const type of inputs) element.removeEventListener(type, input);
      element.ownerDocument.removeEventListener("keydown", key, { capture: true });
      element.removeEventListener("pointerdown", press);
      element.ownerDocument.removeEventListener("pointerup", release, { capture: true });
      element.ownerDocument.removeEventListener("pointercancel", release, { capture: true });
      observer.disconnect();
      added.disconnect();
      jump.value = undefined;
    };
  }, [session]);

  const sent = session.sent.value;
  const seen = useRef(sent);
  useLayoutEffect(() => {
    if (sent === seen.current) return;
    seen.current = sent;
    toEnd();
  }, [sent]);

  const { calls, runs, pending, asking } = useCalls(session);
  // Each entry's row is made once and kept while what it shows is the same, so
  // a turn whose rows are all unchanged is not drawn again (`Turns`).
  const rows = entries.map((entry, n) => {
    const item = entry.kind === "exchange" ? entry.item : entry.kind === "tool" ? entry : undefined;
    const callId: string | undefined = item?.toolCallId;
    const facts: RowFacts = {
      result: callId === undefined ? undefined : calls.results.get(callId),
      origin: callId === undefined ? undefined : calls.jobOrigins.get(callId),
      approved: callId !== undefined && calls.approvals.has(callId),
      running: runs(entry, n),
      asking: callId !== undefined && asking.has(callId),
      pending: pending(entry, n),
      waiting: entry.kind === "prompt" || entry.kind === "budget" ? entry.waiting.value : undefined,
    };
    const kept = rowsMade.get(entry);
    if (kept && sameFacts(kept.facts, facts)) return kept.row;
    const made = jobRow(rowOf(entry, <Entry key={keyOf(entry)} session={session} entry={entry} result={facts.result}
      running={facts.running} asking={facts.asking} jobSubject={facts.origin?.subject} />), calls);
    const row = facts.pending ? { ...made, pending: facts.pending } : made;
    rowsMade.set(entry, { facts, row });
    return row;
  });
  const mark = useMemo(() => (turn: readonly Row[]) => turn.some(row => row.callId !== undefined) && <LiveMark marks={marks} rows={turn} />, [marks]);

  // Keep inspected work at the same point in the Exchange when the Worked
  // line appears. Record this as a layout adjustment, not a scroll gesture.
  const workPosition = useCallback((anchor: HTMLElement) => {
    const element = scroller.current;
    if (!element) return;
    const viewport = element.getBoundingClientRect();
    const bounds = anchor.getBoundingClientRect();
    const visible = bounds.bottom > viewport.top && bounds.top < viewport.bottom;
    if (!visible) return;
    return () => {
      if (!anchor.isConnected) return;
      position(element, element.scrollTop + anchor.getBoundingClientRect().top - bounds.top);
      session.followLatest = element.scrollHeight - element.clientHeight - element.scrollTop <= 2;
    };
  }, [session]);

  return (
    <div class="exchange-pane" ref={pane}>
      <div id="live" ref={scroller} role="region" aria-label="Conversation">
        <div class="exchange-content" ref={content}>
          {session.running && !busy && !entries.length && !session.start?.chatOnly && !session.session.autoFrom && !session.run.value && !session.awaitingSnapshot.value && <SessionStart session={session} />}
          <EarlierMessages from={session.session.autoFrom}/>
          <Turns rows={rows} running={busy} mark={mark} workPosition={workPosition} />
        </div>
      </div>
    </div>
  );
}

/**
 * The calls of the running turn: the results shown in their cards, the calls running now, and
 * what the turn waits on at an entry. A call with no result yet is running, unless its permission
 * prompt is still unanswered. Only the last turn counts: an older call left without a result never ran.
 */
type CallsIndex = { entries: readonly LiveEntry[]; calls: ChatCallIndex; turnStart: number; prompts: Extract<LiveEntry, { kind: "prompt" }>[] };

/** Each open session's index, shared by the Exchange and the Working Line. */
const indexes = new WeakMap<LiveSession, CallsIndex>();

/**
 * The index brought up to date with `entries`. Entries are added at the end, so only the new ones
 * are read; when any before them changed (a removal, a reconnect's snapshot) it is made again.
 */
function indexCalls(session: LiveSession, entries: readonly LiveEntry[]): CallsIndex {
  const known = indexes.get(session);
  if (known?.entries === entries) return known;
  const seen = known?.entries.length ?? 0;
  const extends_ = known !== undefined && seen <= entries.length && (seen === 0 || entries[seen - 1] === known.entries[seen - 1]);
  const index: CallsIndex = extends_ ? { ...known, entries } : { entries, calls: new ChatCallIndex(), turnStart: -1, prompts: [] };
  for (let n = extends_ ? seen : 0; n < entries.length; n++) {
    const entry = entries[n]!;
    // A tool call's result shows in its card, whether the call was recorded before the page opened or made since.
    if (entry.kind === "exchange") index.calls.add(entry.item);
    else if (entry.kind === "tool") index.calls.add({ ...entry, kind: "tool_call" });
    else if (entry.kind === "prompt") {
      index.calls.add({ kind: "permission", toolCallId: entry.prompt.toolCallId });
      index.prompts = [...index.prompts, entry];
    }
    if (entry.kind === "exchange" && itemRole(entry.item) === "developer") index.turnStart = n;
  }
  indexes.set(session, index);
  return index;
}

const ANSWER = "waiting for your answer";

// A streamed delta only changes signals inside the same entries. Do not scan
// the whole transcript for each token or timer tick. Prompts remain reactive.
function useCalls(session: LiveSession) {
  const entries = session.entries.value;
  const busy = session.busy.value;
  const { calls, turnStart, prompts } = indexCalls(session, entries);
  const asking = new Set(prompts.flatMap(entry => entry.waiting.value ? [entry.prompt.toolCallId] : []));
  const callOf = (entry: LiveEntry) =>
    entry.kind === "tool" ? entry : entry.kind === "exchange" && entry.item?.kind === "tool_call" ? (entry.item as { toolCallId: string; name: string }) : undefined;
  const runs = (entry: LiveEntry, n: number) => {
    const call = callOf(entry);
    return busy && n > turnStart && call !== undefined && !calls.results.has(call.toolCallId) && !asking.has(call.toolCallId);
  };
  const pending = (entry: LiveEntry, n: number): string | undefined => {
    if (runs(entry, n)) return `running ${callOf(entry)!.name}`;
    if (busy && entry.kind === "prompt" && entry.waiting.value) return ANSWER;
    return undefined;
  };
  return { calls, runs, pending, asking, turnStart };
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
        title={`${busy && progress ? tokenWords(progress) + " · " : ""}Context: ${context.tokens.toLocaleString()} tokens${context.limit ? ` of ${context.limit.toLocaleString()}` : ""}. Opens Usage.`}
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
      <span class={busy && context ? "turn-tokens" : undefined}>{` · ${tokenWords(progress)}`}</span>
      {context && (
        <>
          <span class="usage-divider">{" · "}</span>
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
  // Nothing works while the developer is waited for, so it says that alone.
  if (waits?.what === ANSWER) return (
    <div class="working-line" aria-live="off">
      <span class="work-detail">{`Waiting for your answer${waits.since === undefined ? "" : ` ${elapsed(now - waits.since)}`}`}</span>
      {figures}
    </div>
  );
  const doing = waits ? ` · ${waits.what}${waits.since === undefined ? "" : ` for ${elapsed(now - waits.since)}`}` : "";
  return (
    <div class="working-line" aria-live="off">
      <strong class="activity" title={`Working${doing}`}>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" opacity=".22" />
          <path d="M10 2.5a7.5 7.5 0 0 1 7.5 7.5" stroke-linecap="round" />
        </svg><span class="work-word">Working</span>{start !== undefined && <span class="work-time">{` ${elapsed(now - start)}`}</span>}</strong>
      {doing && <span class="work-detail" title={doing.slice(3)}>{doing}</span>}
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
      return { key, role: "work", ...callRow(entry), callId: entry.toolCallId, node, ...time };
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

/** What an entry's row shows besides the entry itself: while they stay the same, its row is the one made before. */
type RowFacts = { result?: ToolResult; origin?: { subject: string }; approved: boolean; running: boolean; asking: boolean; pending?: string; waiting?: boolean };
const rowsMade = new WeakMap<LiveEntry, { facts: RowFacts; row: Row }>();
const sameFacts = (a: RowFacts, b: RowFacts) =>
  a.result === b.result && a.origin === b.origin && a.approved === b.approved && a.running === b.running && a.asking === b.asking && a.pending === b.pending && a.waiting === b.waiting;

/** One entry, drawn again only when it or what it shows changed. A call's output is read only while it has no result. */
const Entry = memo(function Entry({ session, entry, result, running, asking, jobSubject }: { session: LiveSession; entry: LiveEntry; result?: ToolResult; running: boolean; asking: boolean; jobSubject?: string }) {
  switch (entry.kind) {
    case "exchange":
      // A `delegate` card lists its workers itself (components/workers.tsx), each cancellable while it runs.
      return <ExchangeItem item={entry.item} result={result} running={running} asking={asking} jobSubject={jobSubject} live={entry.item?.kind === "tool_call" && !result ? session.outputs.value.get(entry.item.toolCallId) : undefined} />;
    case "reply":
      return (
        <div class="item reply">
          <Who text="model" />
          {entry.goalReview && !entry.streaming.value ? <GoalReview text={entry.text.value} /> : <ReplyText text={entry.text.value} streaming={entry.streaming.value} />}
        </div>
      );
    case "thinking":
      return <Thinking text={entry.text.value} ms={entry.ms.value} since={entry.since} />;
    case "tool":
      return <ToolCard name={entry.name} args={entry.arguments} skillName={entry.skillName} previous={entry.previous} result={result} running={running} asking={asking} live={result ? undefined : session.outputs.value.get(entry.toolCallId)} callId={entry.toolCallId} jobSubject={jobSubject} />;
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
});
