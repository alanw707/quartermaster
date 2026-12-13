import { join } from "node:path";
import { qmHome, sessionsTrashDir } from "./paths.ts";
import { withFileLock } from "./file-update.ts";
import { existsSync, readdirSync, statSync } from "node:fs";
import { budgetState, type BudgetDecision, type BudgetSettings, type BudgetState, type ScopeState, type RequestCeiling } from "./budgets.ts";
import { readRecord } from "./record.ts";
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

/** Cache compact accounting data, never a frozen tree membership. A worker
 * can be continued or created by another process between any two requests. */
type LedgerRow = { id: string; size: number; mtimeMs: number; events: Events; brief?: { chief: string }; incomplete: boolean };

class BudgetRecords {
  private readonly cache = new Map<string, LedgerRow>();

  read(live: ReadonlySet<string>, rootId: string, now: Date, settings: BudgetSettings, strict: boolean) {
    const start = new Date(now);
    if (settings.month) start.setDate(1);
    start.setHours(0, 0, 0, 0);
    const period: Events[] = [];
    const rows: LedgerRow[] = [];
    const trash = sessionsTrashDir();
    const paths = recordPaths();
    if (strict && existsSync(trash)) {
      for (const file of readdirSync(trash)) if (file.endsWith(".jsonl")) paths.push(join(trash, file));
    }
    for (const path of paths) {
      const id = path.replace(/^.*[\\/]/, "").replace(/\.jsonl$/, "");
      // For a live member only its immutable parent link matters.
      const local = live.has(id);
      const known = this.cache.get(path);
      if (local && !settings.tree) continue;
      if (local && known) {
        rows.push(known);
        continue;
      }
      try {
        const { size, mtimeMs } = statSync(path);
        const inPeriod = !local && (settings.month || settings.day) && mtimeMs >= start.getTime();
        if (!settings.tree && !inPeriod) continue;
        let row = known;
        if (!row || row.size !== size || row.mtimeMs !== mtimeMs) {
          let incomplete = false;
          const record = readRecord(path, () => { incomplete = true; });
          const from = record.find(e => e.type === "started_from" && e.kind === "brief");
          const brief = typeof from?.chief === "string" ? { chief: from.chief } : undefined;
          row = { id, size, mtimeMs, incomplete, ...(brief ? { brief } : {}), events: record.filter(budgetEvent).map(compact) };
          this.cache.set(path, row);
        }
        if (settings.tree) rows.push(row);
        if (inPeriod) {
          if (strict && row.incomplete) throw new Error("Incomplete budget record");
          period.push(row.events);
        }
      } catch (error) {
        if (strict) throw error;
      }
    }
    const members = new Map<string, Events>();
    const tree = settings.tree && treeOf(rows, rootId);
    for (const { node: { session } } of tree ? flatten(tree) : []) {
      if (strict && session.incomplete) throw new Error("Incomplete tree budget record");
      if (!live.has(session.id)) members.set(session.id, session.events);
    }
    return { members, period };
  }
}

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
    this.records = settings.tree || settings.day || settings.month ? new BudgetRecords() : undefined;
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
