import { statSync } from "node:fs";
import { budgetState, type BudgetDecision, type BudgetSettings, type BudgetState, type ScopeState } from "./budgets.ts";
import { readRecord } from "./record.ts";
import { recordPaths, summariseFile } from "./sessions.ts";
import { flatten, treeOf } from "./workers/tree.ts";

/**
 * A Session Tree's budgets at run time (milestone twelve, ticket 03): one `TreeBudget` for a chief and
 * every worker it starts, shared in the process, so the tree is judged as one and pauses as one.
 *
 * Before every request, each session of the tree calls `check` (runner.ts wraps the stream the loop
 * sends through, so no request goes out unchecked). It judges `budgetState` on every member's events
 * (live sessions' own, their running turn included; the tree's ended sessions read from their records
 * once; for a day budget, every other record changed today), and when a budget is reached the tree's
 * chief asks the developer, once for the whole tree: every other session that reaches a request
 * boundary meanwhile waits on the same answer. A raise is recorded and the requests go on; a stop
 * ends each session's turn at its next request, until the chief's next turn.
 */

type Events = readonly { type: string; time?: string; [field: string]: unknown }[];

/** What the budgets read of a record: turns and decisions. */
const counted = (event: { type: string }) => event.type === "request" || event.type === "turn_usage" || event.type === "budget_decided";

const compact = (event: Events[number]) => event.type === "request" ? { type: event.type, time: event.time! } : event;

/** Ask the developer about a reached budget; `sessionId` is the session that reached it. */
export type BudgetAsk = (state: ScopeState, sessionId: string, signal?: AbortSignal) => Promise<BudgetDecision>;

/** Cache only budget events in the current period, outside the live tree. */
class DayRecords {
  private readonly cache = new Map<string, { size: number; mtimeMs: number; events: Events }>();

  read(skip: ReadonlySet<string>, now: Date, monthly: boolean): Events[] {
    const start = new Date(now);
    if (monthly) start.setDate(1);
    start.setHours(0, 0, 0, 0);
    const found: Events[] = [];
    for (const path of recordPaths()) {
      const id = path.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "");
      if (skip.has(id)) continue;
      let stat;
      try {
        stat = statSync(path);
      } catch {
        continue;
      }
      if (stat.mtimeMs < start.getTime()) continue;
      const known = this.cache.get(path);
      if (known?.size === stat.size && known.mtimeMs === stat.mtimeMs) {
        found.push(known.events);
        continue;
      }
      try {
        const events = readRecord(path, () => {}).filter(counted).map(compact);
        this.cache.set(path, { size: stat.size, mtimeMs: stat.mtimeMs, events });
        found.push(events);
      } catch {
        // A damaged record counts nothing: the day budget cannot read it.
      }
    }
    return found;
  }
}

/** The events of every session in `sessionId`'s tree but itself, from their records. */
function treeOnDisk(sessionId: string): Map<string, Events> {
  const out = new Map<string, Events>();
  try {
    const tree = treeOf(recordPaths().map(summariseFile), sessionId);
    for (const { node } of tree ? flatten(tree) : []) {
      if (node.session.id === sessionId) continue;
      out.set(node.session.id, readRecord(node.session.path, () => {}).filter(counted).map(compact));
    }
  } catch {
    // Unreadable records leave the tree as the live sessions.
  }
  return out;
}

export class TreeBudget {
  private readonly live = new Map<string, () => Events>();
  private readonly onDisk: Map<string, Events>;
  private readonly pending = new Map<string, string>();
  private readonly day: DayRecords | undefined;
  private asking: Promise<BudgetDecision> | undefined;
  /** Set by a stop: every request of the tree is refused until the chief's next turn (`reset`). */
  private stopped = false;
  /** The chief's: asks the developer and records the decision. Without one, a reached budget stops. */
  asker: BudgetAsk | undefined;

  private constructor(
    readonly settings: BudgetSettings,
    readonly rootId: string,
  ) {
    const wide = !!(settings.tree || settings.day || settings.month);
    this.onDisk = wide ? treeOnDisk(rootId) : new Map();
    this.day = settings.day || settings.month ? new DayRecords() : undefined;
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

  /** The chief's next turn: a stop applies no more (the budget, still reached, is asked about again). */
  reset(): void {
    this.stopped = false;
  }

  /** The budgets judged for `sessionId` now. */
  state(sessionId: string, now = new Date()): BudgetState {
    const members = new Map(this.onDisk);
    for (const [id, events] of this.live) members.set(id, events());
    for (const [id, time] of this.pending) members.set(id, [...(members.get(id) ?? []), { type: "request", time }]);
    const tree = [...members.values()];
    const day = this.day ? [...tree, ...this.day.read(new Set(members.keys()), now, !!this.settings.month)] : undefined;
    return budgetState({ sessionId, session: members.get(sessionId) ?? [], tree, ...(day ? { day } : {}) }, this.settings, now);
  }

  dispatched(sessionId: string): void {
    this.pending.delete(sessionId);
  }

  /**
   * Before a request of `sessionId`: true to send it, false when the turn is to stop. While the
   * developer is asked, every session of the tree waits here. `onReached` hears each reached budget
   * this session found before it waits on the answer (the runner records `budget_reached`).
   */
  async check(sessionId: string, onReached: (state: ScopeState) => void, signal?: AbortSignal): Promise<boolean> {
    // One in-flight provider stream per session. Retire an undispatched attempt.
    this.pending.delete(sessionId);
    for (;;) {
      if (this.stopped || signal?.aborted) return false;
      if (this.asking) {
        const decision = await waitOr(this.asking, signal);
        if (!decision || decision.decision === "stop") return false;
        continue;
      }
      const reached = this.state(sessionId).reached;
      if (!reached) {
        if (Object.values(this.settings).some(b => b?.unit === "requests")) this.pending.set(sessionId, new Date().toISOString());
        return true;
      }
      onReached(reached);
      if (!this.asker) {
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
