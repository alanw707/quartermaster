import { join } from "node:path";
import { qmHome, sessionsTrashDir } from "./paths.ts";
import { withFileLock } from "./file-update.ts";
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { budgetState, type BudgetDecision, type BudgetSettings, type BudgetState, type ScopeState, type RequestCeiling } from "./budgets.ts";
import { DamagedRecordError, firstLines } from "./record.ts";
import { recordPaths } from "./sessions.ts";
import { flatten, treeOf } from "./workers/tree.ts";

/**
 * A Session Tree's budgets at run time (milestone twelve, ticket 03): one `TreeBudget` for a chief and
 * every worker it starts, shared in the process, so the tree is judged as one and pauses as one.
 *
 * Before every request, each session of the tree calls `check` (runner.ts wraps the stream the loop
 * sends through, so no request goes out unchecked). It judges `budgetState` on every member's events
 * (live sessions' own, their running turn included; the tree's ended sessions read from their records
 * at admission; for a day budget, every other record changed today), and when a budget is reached the tree's
 * chief asks the developer, once for the whole tree: every other session that reaches a request
 * boundary meanwhile waits on the same answer. A raise is recorded and the requests go on; a stop
 * ends each session's turn at its next request, until the chief's next turn.
 */

type Events = readonly { type: string; time?: string; [field: string]: unknown }[];

/** What the budgets read of a record: turns and decisions. */
export const budgetEvent = (event: { type: string }) => event.type === "request" || event.type === "turn_usage" || event.type === "budget_decided" || event.type === "budget_reserved" || event.type === "budget_settled";

const compact = (event: Events[number]) => event.type === "request" ? { type: event.type, time: event.time! } : event;

/** Ask the developer about a reached budget; `sessionId` is the session that reached it. */
export type BudgetAsk = (state: ScopeState, sessionId: string, signal?: AbortSignal) => Promise<BudgetDecision>;

/**
 * What the budgets know of one record, kept process-wide and shared by every `TreeBudget`: its
 * compact budget events, read once. A record is append-only (ADR-0003), so when it grows only the
 * bytes after `offset` are read; one that shrank, or whose first bytes changed, is read again from
 * the start. Accounting data only: a tree's membership is worked out afresh for every request,
 * since a worker can be continued or created by another process between any two.
 */
type Ledger = {
  size: number;
  mtimeMs: number;
  /** The record's first bytes when it was first read: a record replaced since is read again whole. */
  head: Buffer;
  /** Bytes read so far: up to the end of the last whole line. */
  offset: number;
  /** Lines read so far, for a damaged line's number. */
  lines: number;
  /** The budget events of the whole lines read. */
  whole: Events[number][];
  /** A whole line that could not be read: the record is damaged if any line follows it. */
  damaged?: { line: number; message: string };
  /** The budget events, with an unterminated last line's when it reads. */
  events: Events;
  /** The last line cannot be read (a writer stopped part-way through it). */
  incomplete: boolean;
};

const ledgers = new Map<string, Ledger>();
const HEAD_BYTES = 4096;

function readAt(fd: number, position: number, length: number): Buffer {
  const data = Buffer.allocUnsafe(length);
  let got = 0;
  while (got < length) {
    const n = readSync(fd, data, got, length - got, position + got);
    if (!n) break;
    got += n;
  }
  return data.subarray(0, got);
}

/** The ledger of the record at `path`, `size` bytes long and modified at `mtimeMs`, read as far as it has grown. */
function ledgerOf(path: string, size: number, mtimeMs: number): Ledger {
  const known = ledgers.get(path);
  if (known && known.size === size && known.mtimeMs === mtimeMs) return known;
  const fd = openSync(path, "r");
  try {
    const head = readAt(fd, 0, Math.min(HEAD_BYTES, size));
    // Grown in place: the same first bytes, and at least as long as what was read.
    const grows = known && size > known.size && head.subarray(0, known.head.length).equals(known.head) && known.head.length <= head.length;
    const ledger: Ledger = grows ? { ...known, whole: known.whole.slice() }
      : { size: 0, mtimeMs: 0, head, offset: 0, lines: 0, whole: [], events: [], incomplete: false };
    if (!grows) ledgers.delete(path);
    const take = (line: Buffer) => {
      ledger.lines++;
      if (!line.length) return;
      if (ledger.damaged) throw new DamagedRecordError(path, ledger.damaged.line, ledger.damaged.message);
      try {
        const event = JSON.parse(line.toString("utf8")) as Events[number];
        if (budgetEvent(event)) ledger.whole.push(compact(event));
      } catch (error) {
        ledger.damaged = { line: ledger.lines, message: (error as Error).message };
      }
    };
    let rest: Buffer[] = [];
    let position = ledger.offset;
    for (let at = ledger.offset; at < size;) {
      const chunk = readAt(fd, at, Math.min(1024 * 1024, size - at));
      if (!chunk.length) break;
      let start = 0;
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
        const piece = chunk.subarray(start, end);
        take(rest.length ? Buffer.concat([...rest, piece]) : piece);
        rest = [];
        start = end + 1;
        position = at + start;
      }
      if (start < chunk.length) rest.push(Buffer.from(chunk.subarray(start)));
      at += chunk.length;
    }
    ledger.offset = position;
    ledger.size = size;
    ledger.mtimeMs = mtimeMs;
    ledger.events = ledger.whole;
    ledger.incomplete = !!ledger.damaged;
    // An unterminated last line: counted when it reads (as `readRecord` would), never consumed.
    const tail = rest.length ? Buffer.concat(rest) : undefined;
    if (tail?.length) {
      if (ledger.damaged) throw new DamagedRecordError(path, ledger.damaged.line, ledger.damaged.message);
      try {
        const event = JSON.parse(tail.toString("utf8")) as Events[number];
        if (budgetEvent(event)) ledger.events = [...ledger.whole, compact(event)];
      } catch {
        ledger.incomplete = true;
      }
    }
    ledgers.set(path, ledger);
    return ledger;
  } finally {
    closeSync(fd);
  }
}

/**
 * A record's link to its chief, from its `started_from` (a brief): written as the record's second
 * line, so only the first two lines are read, once; until both are whole it is read again.
 */
const links = new Map<string, { brief?: { chief: string } }>();
function linkOf(path: string): { brief?: { chief: string } } {
  const known = links.get(path);
  if (known) return known;
  const [first, second] = firstLines(path, 2);
  const parse = (line: string | undefined) => {
    try {
      return line ? JSON.parse(line) as Events[number] : undefined;
    } catch {
      return undefined;
    }
  };
  const start = parse(first);
  const from = parse(second);
  const brief = from?.type === "started_from" && from.kind === "brief" && typeof from.chief === "string" ? { chief: from.chief } : undefined;
  // A live handoff keeps one tree even after both leads and their workers
  // have left memory. Ordinary handoffs still start independent trees.
  const transfer = from?.type === "started_from" && from.liveLead === true && typeof from.sessionId === "string"
    ? { chief: from.sessionId } : undefined;
  const link = brief || transfer ? { brief: brief ?? transfer } : {};
  // A record with its first two lines whole says all it ever will about its chief.
  if (start && from) links.set(path, link);
  return link;
}

class BudgetRecords {
  read(live: ReadonlySet<string>, rootId: string, now: Date, settings: BudgetSettings, strict: boolean) {
    const start = new Date(now);
    if (settings.month) start.setDate(1);
    start.setHours(0, 0, 0, 0);
    const period: Events[] = [];
    const trash = sessionsTrashDir();
    const paths = recordPaths();
    if (strict && existsSync(trash)) {
      for (const file of readdirSync(trash)) if (file.endsWith(".jsonl")) paths.push(join(trash, file));
    }
    const idOf = (path: string) => path.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "");
    if (settings.month || settings.day) {
      for (const path of paths) {
        if (live.has(idOf(path))) continue;
        try {
          const { size, mtimeMs } = statSync(path);
          if (mtimeMs < start.getTime()) continue;
          const ledger = ledgerOf(path, size, mtimeMs);
          if (strict && ledger.incomplete) throw new Error("Incomplete budget record");
          period.push(ledger.events);
        } catch (error) {
          if (strict) throw error;
        }
      }
    }
    const members = new Map<string, Events>();
    if (!settings.tree) return { members, period };
    // The tree from every record's link to its chief; only its members' events are read.
    const rows: { id: string; path: string; brief?: { chief: string } }[] = [];
    for (const path of paths) {
      try {
        rows.push({ id: idOf(path), path, ...linkOf(path) });
      } catch (error) {
        if (strict) throw error;
      }
    }
    const tree = treeOf(rows, rootId);
    for (const { node: { session } } of tree ? flatten(tree) : []) {
      if (live.has(session.id)) continue;
      try {
        const { size, mtimeMs } = statSync(session.path);
        const ledger = ledgerOf(session.path, size, mtimeMs);
        if (strict && ledger.incomplete) throw new Error("Incomplete tree budget record");
        members.set(session.id, ledger.events);
      } catch (error) {
        if (strict) throw error;
      }
    }
    return { members, period };
  }
}

/** The budgets read records through one `BudgetRecords`, whatever the number of trees in the process. */
const records = new BudgetRecords();

export class TreeBudget {
  private readonly live = new Map<string, () => Events>();
  private readonly pending = new Map<string, Events[number]>();
  readonly reserves: boolean;
  private readonly shared: boolean;
  private readonly records: BudgetRecords | undefined;
  private asking: Promise<BudgetDecision> | undefined;
  /** Set by a stop: every request of the tree is refused until the chief's next turn (`reset`). */
  private stopped = false;
  /** The chief's: asks the developer and records the decision. Without one, a reached budget stops. */
  asker: BudgetAsk | undefined;

  private constructor(
    readonly settings: BudgetSettings,
    readonly rootId: string,
  ) {
    const reserve = (budget: BudgetSettings["day"] | undefined) => !!(budget?.hard || budget?.unit === "requests");
    this.shared = reserve(settings.day) || reserve(settings.month) || reserve(settings.tree);
    this.reserves = this.shared || reserve(settings.session);
    this.records = settings.tree || settings.day || settings.month ? records : undefined;
  }

  /** The tree's budgets for the session `rootId` that starts it; undefined when no budget is set. */
  static for(rootId: string, settings: BudgetSettings): TreeBudget | undefined {
    if (!settings.session && !settings.tree && !settings.day && !settings.month) return undefined;
    return new TreeBudget(settings, rootId);
  }

  /** A session of the tree, live: `events` gives its counted events now, its running turn included. */
  join(sessionId: string, events: () => Events): void {
    this.live.set(sessionId, events);
  }

  /** Once closed, a member can be continued independently in another process. */
  leave(sessionId: string): void {
    this.pending.delete(sessionId);
    this.live.delete(sessionId);
  }

  /** The chief's next turn: a stop applies no more (the budget, still reached, is asked about again). */
  reset(): void {
    this.stopped = false;
  }

  /** The budgets judged for `sessionId` now. */
  state(sessionId: string, now = new Date(), quote?: RequestCeiling): BudgetState {
    const local = new Set([...this.live.keys(), ...this.pending.keys()]);
    const { members, period } = this.records?.read(local, this.rootId, now, this.settings, this.shared)
      ?? { members: new Map<string, Events>(), period: [] };
    for (const [id, events] of this.live) members.set(id, events());
    for (const [id, hold] of this.pending) members.set(id, [...(members.get(id) ?? []), hold]);
    const tree = [...members.values()];
    const day = this.settings.day || this.settings.month ? [
      ...[...local].map(id => members.get(id)!),
      ...period,
    ] : undefined;
    return budgetState({ sessionId, session: members.get(sessionId) ?? [], tree, ...(day ? { day } : {}) }, this.settings, now, quote);
  }

  dispatched(sessionId: string): void {
    this.pending.delete(sessionId);
  }

  /**
   * Before a request of `sessionId`: true to send it, false when the turn is to stop. While the
   * developer is asked, every session of the tree waits here. `onReached` hears each reached budget
   * this session found before it waits on the answer (the runner records `budget_reached`).
   */
  async check(sessionId: string, onReached: (state: ScopeState) => void, signal?: AbortSignal, quote: RequestCeiling = {}, reserve?: () => void): Promise<boolean> {
    // One in-flight provider stream per session. Retire an undispatched attempt.
    this.pending.delete(sessionId);
    for (;;) {
      if (this.stopped || signal?.aborted) return false;
      if (this.asking) {
        const decision = await waitOr(this.asking, signal);
        if (!decision || decision.decision === "stop") return false;
        continue;
      }
      // Keep the decision and durable reservation in the same critical section.
      // The lock never spans a prompt, network wait or provider stream.
      const admit = (): ScopeState | undefined => {
        const now = new Date();
        const reached = this.state(sessionId, now, quote).reached;
        if (reached) return reached;
        if (this.reserves) {
          if (reserve) reserve();
          else this.pending.set(sessionId, { type: "budget_reserved", time: now.toISOString(), seq: -1, maximum: quote });
        }
      };
      let reached: ScopeState | undefined;
      try {
        reached = this.shared ? withFileLock(join(qmHome(), "budget"), admit) : admit();
      } catch (error) {
        // Never turn a failed reservation or unreadable period into permission.
        const scope = (["day", "month", "tree", "session"] as const).find(key => this.settings[key])!;
        const budget = this.settings[scope]!;
        reached = { scope, budget, spent: 0, raised: 0, limit: budget.amount, reached: true,
          unknown: { turns: 0, tokens: 0 }, apart: 0, blocked: "Could not verify the shared budget. " + String(error) };
      }
      if (!reached) return true;
      onReached(reached);
      if (reached.blocked || !this.asker) {
        this.stopped = true;
        return false;
      }
      const asking = this.asker(reached, sessionId, signal).catch((): BudgetDecision => ({ decision: "stop" }));
      this.asking = asking;
      const decision = await asking;
      if (this.asking === asking) this.asking = undefined;
      if (decision.decision === "stop") {
        this.stopped = true;
        return false;
      }
    }
  }
}

/** `promise`, or undefined once `signal` aborts first. */
function waitOr<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const onAbort = () => resolve(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then((value) => {
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    });
  });
}
