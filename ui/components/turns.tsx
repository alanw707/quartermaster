/**
 * A session's log, a turn at a time (ADR-0017): a finished turn shows the
 * developer's message, one "Worked for 41s" line, and the model's last reply.
 * Opening that line shows the rest: thinking, tool calls and their results,
 * the replies between them, permission decisions and the turn's usage. The
 * running turn shows everything as it comes, with a timer.
 *
 * The views say what each entry is (`Row.role`); this file only groups them.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { thoughtLine } from "../format.ts";
import { exploredLine, groupExploration } from "../state/exploration.ts";
import { Markdown } from "./markdown.tsx";
import { autoCollapseOutput } from "../state/details.ts";
import { showTimes } from "../state/appearance.ts";
import { firstOpenTurn } from "../state/turn-chain.ts";
import { useOpen } from "./tool-card.tsx";
import { memo } from "../memo.ts";

/**
 * What an entry is to its turn:
 * - `developer`: a message the developer sent, which starts a turn;
 * - `reply`: a reply of the model's; the turn's last one stays shown;
 * - `work`: shown when the turn is opened: thinking, tools, notes, usage;
 * - `keep`: always shown: a warning, a failure, a dialog, a waiting prompt;
 * - `apart`: between turns, never grouped: the session's end, a continuation.
 * `steer`: a developer message sent as a steer: it redirects the turn before it rather than following a finished one.
 * `ends`: the entry that closes its turn (its usage). `tool`: a tool call, `thought`: a thought; both counted on the line. `failed`: a tool call that failed, counted too.
 * `pending`: what the turn is waiting on in this entry, while it is: "running shell", "waiting for your answer".
 * `toolName`, `subject`: a tool call's tool and what it worked on, as its card's line says (milestone six, for the Explored row).
 * `note`: a note to the model (an extension's message, a recall note), queued ahead of the turn it is for.
 * `silent`: renders nothing (a result shown in its card, a read-only permission decision); it does not end an Explored run.
 * `jobActivity`, `quietPollFor`: a shell that started a job, or an uneventful check linked to that call.
 * `callId`: a tool call's id, by which a turn that changed files is found (milestone nine's "Not verified" mark).
 */
export type Role = "developer" | "reply" | "work" | "keep" | "apart";
export type Row = { key: string | number; role: Role; ends?: boolean; tool?: boolean; failed?: boolean; thought?: () => { ms?: number; text: string }; pending?: string; time?: number; toolName?: string; subject?: string; silent?: boolean; note?: boolean; steer?: boolean; callId?: string; jobActivity?: boolean; quietPollFor?: string; node: ComponentChildren };

/** A run of reads, lists and searches as one Explored row (milestone six, spec section 5). */
export const grouped = (rows: readonly Row[]): Row[] =>
  withJobPolls(groupExploration(rows, (run) => {
    const calls = run.filter((row) => row.toolName !== undefined);
    const pending = run.findLast((row) => row.pending !== undefined);
    return { key: run[0]!.key, role: "work", tool: true, time: run[0]!.time, ...(pending ? { pending: pending.pending, time: pending.time } : {}), node: <Explored key={run[0]!.key} rows={run} calls={calls} /> };
  }));

/** Only attach to an origin in this visible group of work, never in an earlier turn. */
function withJobPolls(rows: Row[]): Row[] {
  if (!rows.some(row => row.toolName === "shell" && row.callId)) return rows;
  const polls = new Map<string, Row[]>();
  const out: Row[] = [];
  for (const row of rows) {
    const history = row.quietPollFor === undefined ? undefined : polls.get(row.quietPollFor);
    if (history) history.push(row);
    else if (row.toolName === "shell" && row.callId) {
      const history: Row[] = [];
      if (row.jobActivity) polls.set(row.callId, history);
      out.push({ ...row, node: <JobActivity key={row.key} origin={row.node} polls={history} /> });
    } else out.push(row);
  }
  return out;
}

function JobActivity({ origin, polls }: { origin: ComponentChildren; polls: Row[] }) {
  const [open, onToggle] = useOpen();
  return <div class="job-activity">
    {origin}
    {polls.length > 0 && <details class="item meta job-polls" open={open} onToggle={onToggle}>
      <summary>{`${polls.length} ${polls.length === 1 ? "check" : "checks"} · no new output`}</summary>
      {open && <div class="explored-calls">{polls.map(row => row.node)}</div>}
    </details>}
  </div>;
}

/** "Explored: a.ts, b.ts, /pattern/ in src", running or how many calls; opened, each call's card. */
function Explored({ rows, calls }: { rows: Row[]; calls: Row[] }) {
  const [open, onToggle] = useOpen();
  const subjects = calls.map((row) => row.subject ?? row.toolName!);
  const running = rows.some((row) => row.pending !== undefined);
  return (
    <div class="item tool card explored" data-tool="explored">
      <details open={open} onToggle={onToggle}>
        <summary>
          <span class="tool-name">Explored</span>
          <code class="subject" title={subjects.join("\n")}>
            {exploredLine(subjects)}
          </code>
          <span class="status">{running ? "running" : `${calls.length} calls`}</span>
        </summary>
        {open && <div class="explored-calls">{rows.map((row) => row.node)}</div>}
      </details>
    </div>
  );
}

type Turn = { rows: Row[]; apart?: boolean };

/**
 * The rows in turns: each from a developer message to the next; rows before the first are a turn of their own,
 * and so is work that follows a turn's end without a developer message.
 */
export function groupTurns(rows: readonly Row[]): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | undefined;
  for (const row of rows) {
    // Retain the live ticker, but don't leave an empty step, count or timestamp after a brief thought.
    const thought = row.thought?.();
    if (thought && thought.ms !== undefined && thought.ms < LONG_THOUGHT_MS && !thought.text?.trim()) continue;
    if (row.role === "apart") {
      turns.push({ rows: [row], apart: true });
      current = undefined;
      continue;
    }
    // A developer message starts a turn, unless the turn has only developer messages so far (a queued pair). Notes
    // queued just before it (an extension's note for the next turn) are for that turn, and go with it.
    if (row.role === "developer" && !(current && current.rows.every((r) => r.role === "developer"))) {
      const queued: Row[] = [];
      while (current?.rows.at(-1)?.note) queued.unshift(current.rows.pop()!);
      if (current && !current.rows.length) turns.pop();
      turns.push((current = { rows: queued }));
    }
    // Work after a turn's end with no developer message of its own (a goal's rounds, an automatic continuation)
    // is a turn of its own: joined to the ended turn, it was folded under that turn's Worked line, below its last reply.
    if ((row.role === "work" || row.role === "reply") && current?.rows.some((r) => r.ends)) current = undefined;
    if (!current) turns.push((current = { rows: [] }));
    current.rows.push(row);
  }
  return turns;
}

/** "41s", "3m 12s". */
export function elapsed(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * What goes under a finished turn's final reply, given the turn's rows: the "Not verified" mark
 * (milestone nine, ticket 05) for a turn that changed files and is not verified. Nothing by default.
 */
export type TurnMark = (rows: readonly Row[]) => ComponentChildren;

type WorkPosition = (anchor: HTMLElement) => (() => void) | undefined;

/** The log: finished turns folded, the last one open while `running`. */
export function Turns({ rows, running, mark, workPosition }: { rows: readonly Row[]; running: boolean; mark?: TurnMark; workPosition?: WorkPosition }) {
  // A turn whose rows are the same rows as before keeps its array, so its view is not drawn again.
  const kept = useRef(new Map<string | number, Row[]>());
  const turns = groupTurns(rows);
  const next = new Map<string | number, Row[]>();
  for (const turn of turns) {
    const key = turn.rows[0]!.key;
    const before = kept.current.get(key);
    if (before && before.length === turn.rows.length && before.every((row, n) => row === turn.rows[n])) turn.rows = before;
    next.set(key, turn.rows);
  }
  kept.current = next;
  // Keep the two latest turns ready for immediate inspection. Older summaries
  // and replies still participate in layout, so scrolling needs no height estimates.
  let recent = turns.length;
  let count = 0;
  while (recent > 0 && count < 2) {
    recent--;
    if (!turns[recent]!.apart) count++;
  }
  const open = firstOpenTurn(turns, running);
  return (
    <>
      {turns.map((turn, n) => {
        const after = n > 0 ? lastTime(turns[n - 1]!.rows) : "";
        if (turn.apart) return <>{turn.rows.map(timer(after))}</>;
        const finished = n < open;
        return <TurnView key={turn.rows[0]!.key} rows={turn.rows} finished={finished} mark={mark} recent={n >= recent} workPosition={workPosition} after={after} />;
      })}
    </>
  );
}

const TurnView = memo(function TurnView({ rows, finished, mark, recent, workPosition, after }: { rows: Row[]; finished: boolean; mark?: TurnMark; recent: boolean; workPosition?: WorkPosition; after?: string }) {
  const [mounted, setMounted] = useState(recent);
  const [expanded, setExpanded] = useState(false);
  const work = useRef<HTMLDivElement>(null);
  const wasRunning = useRef(false);
  const inspected = useRef(false);
  // Snapshot before the DOM diff inserts the Worked line. Leaving the same
  // work subtree in place preserves nested disclosures, focus and local scroll.
  const workNode = finished && wasRunning.current ? work.current : null;
  const active = workNode?.ownerDocument.activeElement;
  const selection = workNode?.ownerDocument.getSelection();
  const selectedNode = selection && !selection.isCollapsed
    ? [selection.anchorNode, selection.focusNode].find(node => workNode?.contains(node)) : null;
  const selected = selectedNode instanceof HTMLElement ? selectedNode : selectedNode?.parentElement;
  const anchor = !workNode ? null
    : active instanceof HTMLElement && workNode.contains(active) ? active
    : selected && workNode.contains(selected) ? selected
    : workNode.querySelector<HTMLElement>("details[open]") ??
      (!autoCollapseOutput.value && workNode.querySelector<HTMLElement>("pre.output.live"));
  const restore = workNode && workPosition && (anchor && workPosition(anchor) ||
    Array.from(workNode.querySelectorAll<HTMLElement>("details[open]"), workPosition).find(Boolean));
  useLayoutEffect(() => {
    wasRunning.current = !finished;
    if (anchor) {
      inspected.current = true;
      setExpanded(true);
      restore?.();
    }
  });

  const finalReply = rows.findLast((row) => row.role === "reply");
  const developers = rows.filter((row) => row.role === "developer");
  // One gutter through the turn, in the order rows show; steps folded away under "Worked" keep their own,
  // so a time hidden there never hides the next visible row's.
  const open = !finished || !!anchor || expanded;
  const stamp = timer(after), step = open ? stamp : timer();
  // Keep the trailing reply outside the work subtree while it streams. If more
  // work follows, that reply was intermediate and belongs with the work.
  const lastWork = finished ? -1 : rows.findLastIndex(row => row.role === "work" && !row.silent && !row.ends);
  const inTail = (row: Row, n: number) => n > lastWork && (row.role === "keep" || row === finalReply);
  const tail = finished ? [...rows.filter(row => row.role === "keep"), ...(finalReply ? [finalReply] : [])] : rows.filter(inTail);
  // Group before moving warnings and the final reply into the tail. Removing
  // either boundary first can turn inspected reads into a closed Explored row.
  const outside = new Set([...developers, ...tail]);
  // Show the current plan during work; keep failures and the full history under Worked.
  if (!finished) {
    let latest: Row | undefined;
    for (const row of rows) {
      if (row.toolName !== "tasks" || row.failed) continue;
      if (latest) outside.add(latest);
      latest = row;
    }
  }
  const folded = rows.filter(row => !outside.has(row));
  const start = rows.find((row) => row.time !== undefined)?.time;
  const end = (rows.find((row) => row.ends) ?? rows.findLast((row) => row.time !== undefined))?.time;
  const tools = folded.filter((row) => row.tool).length;
  const failed = folded.filter((row) => row.failed).length;
  const thoughts = folded.filter((row) => row.thought).length;
  const took = start !== undefined && end !== undefined && end > start ? `Worked for ${elapsed(end - start)}` : "Worked";
  return (
    <section class={`turn${!finished ? " running" : anchor || inspected.current ? " inspected" : ""}`} data-turn={rows[0]!.key}>
      {developers.map(stamp)}
      {folded.length > 0 && (
        <details class={finished ? "worked" : "working-items"} open={open} onToggle={event => {
          if (!finished) return;
          setExpanded(event.currentTarget.open);
          if (event.currentTarget.open) setMounted(true);
        }}>
          <summary hidden={!finished}>
            {took}
            {thoughts > 0 && <span class="muted">{` · ${thoughts} thought${thoughts === 1 ? "" : "s"}`}</span>}
            {tools > 0 && <span class="muted">{` · ${tools} tool call${tools === 1 ? "" : "s"}`}</span>}
            {failed > 0 && ` · ${failed} failed`}
          </summary>
          {(!finished || mounted || recent || anchor || inspected.current) && <div class="worked-items" ref={work}>{grouped(rows).map(row => outside.has(row) ? null : step(row))}</div>}
        </details>
      )}
      {tail.map(stamp)}
      {finished && mark?.(rows)}
    </section>
  );
});

/** "Working 12s", counting up each second; with `doing`, "Working 3m 0s · running shell for 42s". */
function Ticker({ since, label, doing, doingSince }: { since: number; label: string; doing?: string; doingSince?: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const what = doing === undefined ? "" : ` · ${doing}${doingSince === undefined ? "" : ` for ${elapsed(now - doingSince)}`}`;
  return <div class="item meta ticker" aria-live="off">{`${label} ${elapsed(now - since)}${what}`}</div>;
}

/**
 * The model's thinking: "Thought for 12s · Designing the parser", its summary's heading on the
 * line (as a tool card says what it did), opened to read the summary. A provider that sends it
 * encrypted gives no summary, so there is nothing to open. `since`: thinking now, timed as it goes.
 */
const LONG_THOUGHT_MS = 10_000;
export function Thinking({ text, ms, since }: { text: string; ms?: number; since?: number }) {
  if (ms === undefined && since !== undefined) {
    return (
      <div class="item thinking">
        <Ticker since={since} label="Thinking" />
        {text && <Markdown text={text} streaming />}
      </div>
    );
  }
  const label = ms !== undefined ? `Thought for ${elapsed(ms)}` : "Thought";
  if (!text?.trim()) return <div class="item thinking meta">{label}</div>;
  const about = thoughtLine(text);
  const [first, ...rest] = text.trim().split("\n");
  const heading = first!.trim().replace(/^#+\s+/, "").replace(/^(\*\*|__)(.+)\1$/, "$2");
  // Only lift a complete heading. Keep long lines, code and rich Markdown intact.
  const body = heading === about && !/[\[<>~]/.test(heading) ? rest.join("\n").trimStart() : text;
  if (!body) return <div class="item thinking">{about}{(ms ?? 0) >= LONG_THOUGHT_MS && ` · ${label}`}</div>;
  return (
    <details class="item thinking">
      <summary>
        {/* What it was about says more than how long it took: that is told only of a long one. */}
        {about && <span class="about" title={about}>{about}</span>}
        {(!about || (ms ?? 0) >= LONG_THOUGHT_MS) && <span class="thought-label">{label}</span>}
      </summary>
      <Markdown text={body} />
    </details>
  );
}

/**
 * Rows with their times in a gutter, in the order they show. A time the
 * row above already showed is kept for screen readers but not drawn, so the
 * gutter marks only when something new happened, as a log does.
 */
function timer(after = ""): (row: Row) => ComponentChildren {
  let last = after;
  return (row) => {
    if (!showTimes.value || row.time === undefined || row.silent) return row.node;
    const text = clock(row.time);
    const at = new Date(row.time);
    const again = text === last;
    last = text;
    return (
      <div class="timed" key={row.key}>
        <time dateTime={at.toISOString()} class={again ? "again" : undefined}>{text}</time>
        {row.node}
      </div>
    );
  };
}

/** A row's time as the gutter shows it. */
function clock(time: number): string {
  return new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
}

/** The last time a turn's gutter shows, which the next turn's need not show again. */
function lastTime(rows: readonly Row[]): string {
  const row = rows.findLast((r) => r.time !== undefined && !r.silent);
  return row ? clock(row.time!) : "";
}
