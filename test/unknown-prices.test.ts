/**
 * Milestone twelve, ticket 04: an unknown price is "unknown" in every cost display, never $0 or
 * nothing, and a total that leaves turns out says so ("$0.42 + 2 turns at unknown prices").
 * One test per display path: `qm run`'s lines, `qm cost`, `qm sessions`' totals, the tree's
 * totals, the reprice view, eval, and the app's short figures (Exchange, live line, head, Usage).
 */
import { expect, test } from "bun:test";
import { formatTurnUsage, sessionTotal, type Cost, type TurnUsage } from "../src/cost.ts";
import { isUnknownCostText, shortTotal, unknownTurnsWords, withUnknown } from "../src/cost-words.ts";
import { costReport, costTotals, listEntry, summarise, type SessionSummary } from "../src/sessions.ts";
import { treeCostText, treeReportOf } from "../src/workers/tree-cost.ts";
import { reprice } from "../src/reprice.ts";
import { figuresCostWords, usageFigures } from "../src/eval/outcome.ts";
import { totalWords, usageCost, usageWords } from "../ui/state/working-line.ts";
import type { SessionEvent } from "../src/record.ts";

const PRICE = { unit: "USD", perTokens: 1_000_000, input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
const KNOWN: Cost = { provider: "anthropic", unit: "USD", amount: 0.42 };

function turn(n: number, cost: Cost | null, extra: Partial<TurnUsage> = {}): TurnUsage {
  return {
    turn: n,
    provider: "anthropic",
    model: cost ? "claude-sonnet-4-5" : "claude-unlisted",
    requests: 1,
    countedLocally: false,
    tokens: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 },
    price: cost ? PRICE : null,
    cost,
    context: { tokens: 110, limit: null },
    ...extra,
  };
}

const events = (id: string, turns: TurnUsage[], brief?: { chief: string; job: number }): SessionEvent[] =>
  [
    { seq: 1, time: "2026-12-10T10:00:00.000Z", type: "session_start", sessionId: id, cwd: "/work", provider: "anthropic", model: "claude-sonnet-4-5" },
    ...(brief ? [{ seq: 2, time: "2026-12-10T10:00:00.500Z", type: "started_from", kind: "brief", chief: brief.chief, toolCallId: "call_1", job: brief.job }] : []),
    ...turns.map((t, i) => ({ seq: i + 3, time: "2026-12-10T10:00:01.000Z", type: "turn_usage", ...t })),
    { seq: turns.length + 3, time: "2026-12-10T10:00:02.000Z", type: "session_end", reason: "user_exit" },
  ] as unknown as SessionEvent[];

const summary = (id: string, turns: TurnUsage[], brief?: { chief: string; job: number }): SessionSummary =>
  summarise(`/sessions/${id}.jsonl`, events(id, turns, brief), 0);

const mixed = () => [turn(1, KNOWN), turn(2, null), turn(3, null)];

test("the words: unknown turns counted, a total with what it leaves out, nothing known is 'unknown'", () => {
  expect(unknownTurnsWords(1)).toBe("1 turn at an unknown price");
  expect(unknownTurnsWords(2)).toBe("2 turns at unknown prices");
  expect(withUnknown("$1.20", { anthropic: 2 })).toBe("$1.20 + 2 turns at unknown prices (anthropic)");
  expect(withUnknown("$1.20", undefined)).toBe("$1.20");
  expect(withUnknown(undefined, { copilot: 1 })).toBe("unknown (1 turn at an unknown price, copilot)");
  expect(withUnknown(undefined, {})).toBeUndefined();
  expect(shortTotal(["$1.20"], { anthropic: 2 })).toBe("$1.20 + 2 turns at unknown prices");
  expect(shortTotal([], { anthropic: 2 })).toBe("unknown");
  expect(isUnknownCostText("unknown (no price for x, anthropic)")).toBe(true);
  expect(isUnknownCostText("none (no response)")).toBe(false);
});

test("qm run: an unknown turn reads 'unknown', and the session total says what it leaves out", () => {
  const turns = mixed();
  const total = sessionTotal(turns);
  expect(total.unknownTurns).toEqual({ anthropic: 2 });
  const lines = formatTurnUsage(turns[2]!, total);
  expect(lines).toContain("turn 3 cost: unknown (no price for claude-unlisted, anthropic)\n");
  expect(lines).toContain("session cost: $0.420000 (anthropic, USD) + 2 turns at unknown prices (anthropic) over 3 turns\n");
  // Wholly unknown: never $0.
  const none = sessionTotal([turn(1, null)]);
  const only = formatTurnUsage(turn(1, null), none);
  expect(only).toContain("session cost: unknown (1 turn at an unknown price, anthropic) over 1 turn\n");
  expect(only).not.toContain("$");
});

test("qm cost and qm sessions: each turn's cell and the session's total", () => {
  const s = summary("s1", mixed());
  const report = costReport(s);
  expect(report.turns.map((t) => t.costText)).toEqual(["$0.420000 (anthropic, USD)", "unknown (no price for claude-unlisted, anthropic)", "unknown (no price for claude-unlisted, anthropic)"]);
  expect(report.total.costText).toBe("$0.420000 (anthropic, USD) + 2 turns at unknown prices (anthropic)");
  expect(report.total.unknownTurns).toEqual({ anthropic: 2 });
  expect(listEntry(s).costText).toBe("$0.420000 (anthropic, USD) + 2 turns at unknown prices (anthropic)");
  expect(listEntry(summary("s2", [turn(1, null)])).costText).toBe("unknown (1 turn at an unknown price, anthropic)");
});

test("totals over sessions say beside them which turns they leave out", () => {
  const { totals, unpriced } = costTotals([summary("s1", mixed()), summary("s2", [turn(1, null)]), summary("s3", [turn(1, KNOWN)])]);
  expect(totals.map((t) => t.text)).toEqual(["total: $0.840000 (anthropic, USD) over 2 sessions"]);
  expect(unpriced).toEqual([{ provider: "anthropic", sessions: 2, turns: 3, text: "+ 3 turns at unknown prices (anthropic) over 2 sessions, in no total above" }]);
});

test("the Session Tree's totals (qm cost --tree, the Usage tab) count a worker's unknown turns", () => {
  const sessions = [summary("chief", [turn(1, KNOWN)]), summary("w1", [turn(1, null), turn(2, null)], { chief: "chief", job: 1 })];
  const report = treeReportOf(sessions, "chief");
  expect(report.coverage).toMatchObject({ replies: 3, pricedReplies: 1, tokens: 330, pricedTokens: 110, notionalReplies: 0 });
  expect(report.sessions.map((s) => s.total.costText)).toEqual(["$0.420000 (anthropic, USD)", "unknown (2 turns at unknown prices, anthropic)"]);
  const text = treeCostText(report);
  expect(text).toContain("total: $0.420000 (anthropic, USD) over 1 session\n+ 2 turns at unknown prices (anthropic) over 1 session, in no total above\n");
  expect(text).not.toMatch(/\$0\.000000/);
});

test("the reprice view: the session's own cost of an unknown turn is unknown", () => {
  const table = { provider: "anthropic", unit: "USD", perTokens: 1_000_000, models: { "claude-sonnet-4-5": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } } };
  const result = reprice(events("s1", [turn(1, null), turn(2, null)]), { provider: "anthropic", model: "claude-sonnet-4-5" }, table);
  if (result.kind !== "repriced") throw new Error("not repriced");
  expect(result.turns[0]!.own.costText).toBe("unknown (no price for claude-unlisted, anthropic)");
  expect(result.total.own.costText).toBe("unknown (2 turns at unknown prices, anthropic)");
});

test("eval: a trial's and a run's cost say what they leave out", () => {
  const figures = usageFigures(mixed());
  expect(figures.unknownTurns).toBe(2);
  expect(figuresCostWords(figures)).toBe("0.0004 USD + 2 turns at unknown prices (anthropic)");
  expect(figuresCostWords(usageFigures([turn(1, null)]))).toBe("unknown (1 turn at an unknown price, anthropic)");
  // A run file from before the count: one turn per provider.
  expect(figuresCostWords({ cost: [], unpriced: ["copilot"] })).toBe("unknown (1 turn at an unknown price, copilot)");
});

test("the app: an Exchange's and the live view's usage line, a session's head and the Usage tab's total", () => {
  const tokens = { input: 17_900, output: 540, cacheRead: 0, cacheWrite: 0 };
  expect(usageWords(tokens, usageCost("unknown (no price for claude-unlisted, anthropic)"))).toBe("18.4k tokens · cost unknown");
  expect(usageWords(tokens, usageCost("$0.061800 (anthropic, USD)"))).toBe("18.4k tokens · $0.062");
  expect(usageWords(tokens, usageCost("none (no response)"))).toBe("18.4k tokens");
  expect(usageWords(tokens, "unknown")).toBe("18.4k tokens · cost unknown");
  const report = costReport(summary("s1", mixed()));
  expect(totalWords(report.total)).toBe("$0.42 + 2 turns at unknown prices");
  expect(totalWords(costReport(summary("s2", [turn(1, null)])).total)).toBe("unknown");
  expect(totalWords(costReport(summary("s3", [turn(1, KNOWN)])).total)).toBe("$0.42");
  expect(totalWords(costReport(summary("s4", [])).total)).toBeUndefined();
});
