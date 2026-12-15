/**
 * A session's cost total when its turns ran on more than one provider
 * (ADR-0018): costs that add are added, the rest are shown side by side, and
 * "price unknown" is kept for a turn whose price really is unknown.
 */
import { expect, test } from "bun:test";
import { formatTurnUsage, loadPriceTable, priceFor, sessionTotal, type Cost, type TurnUsage } from "../src/cost.ts";
import { costReport, costTotals, listEntry, summarise } from "../src/sessions.ts";
import type { SessionEvent } from "../src/record.ts";

const ANTHROPIC: Cost = { provider: "anthropic", unit: "USD", amount: 0.42 };
const COPILOT: Cost = { provider: "copilot", unit: "credits", amount: 3, alsoIn: [{ unit: "USD", amount: 0.03 }] };

function turn(n: number, provider: string, model: string, cost: Cost | null, extra: Partial<TurnUsage> = {}): TurnUsage {
  return {
    turn: n,
    provider,
    model,
    requests: 1,
    countedLocally: false,
    tokens: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 },
    price: null,
    cost,
    context: { tokens: 110, limit: null },
    ...extra,
  };
}

const events = (turns: TurnUsage[]): SessionEvent[] =>
  [
    { seq: 1, time: "2026-12-10T10:00:00.000Z", type: "session_start", sessionId: "s1", cwd: "/work" },
    ...turns.map((t, i) => ({ seq: i + 2, time: "2026-12-10T10:00:01.000Z", type: "turn_usage", ...t })),
    { seq: turns.length + 2, time: "2026-12-10T10:00:02.000Z", type: "session_end", reason: "user_exit" },
  ] as unknown as SessionEvent[];

test("a session on one provider still totals to one cost, with no other field", () => {
  const total = sessionTotal([turn(1, "anthropic", "claude-sonnet-4-5", ANTHROPIC), turn(2, "anthropic", "claude-haiku-4-5", { ...ANTHROPIC, amount: 0.08 })]);
  expect(total.cost).toEqual({ provider: "anthropic", unit: "USD", amount: 0.5 });
  expect(Object.keys(total).sort()).toEqual(["cacheUnreported", "cost", "countedLocally", "responded", "tokens", "turns"]);
});

test("a session that switched provider totals each provider's costs apart instead of going unknown", () => {
  const turns = [
    turn(1, "anthropic", "claude-sonnet-4-5", ANTHROPIC),
    turn(2, "copilot", "claude-sonnet-4.6", COPILOT),
    turn(3, "anthropic", "claude-sonnet-4-5", { ...ANTHROPIC, amount: 0.08 }),
  ];
  const total = sessionTotal(turns);
  expect(total.cost).toBeNull();
  expect(total.costs).toEqual([{ provider: "anthropic", unit: "USD", amount: 0.5 }, COPILOT]);
  expect(total.unpriced).toBeUndefined();

  expect(formatTurnUsage(turns[2]!, total)).toContain(
    "session cost: $0.500000 (anthropic, USD) + [3.000000 (copilot, credits) = $0.030000 (copilot, USD)] over 3 turns\n",
  );

  const summary = summarise("/sessions/s1.jsonl", events(turns), 0);
  expect(listEntry(summary).costText).toBe("$0.500000 (anthropic, USD) + [3.000000 (copilot, credits) = $0.030000 (copilot, USD)]");
  expect(costReport(summary).total.costText).toBe("$0.500000 (anthropic, USD) + [3.000000 (copilot, credits) = $0.030000 (copilot, USD)]");
});

test("a turn whose price is unknown keeps the total unknown, but the known part is still shown", () => {
  const turns = [turn(1, "anthropic", "claude-sonnet-4-5", ANTHROPIC), turn(2, "copilot", "gpt-4.1", null)];
  const total = sessionTotal(turns);
  expect(total.cost).toBeNull();
  expect(total.costs).toEqual([ANTHROPIC]);
  expect(total.unpriced).toEqual(["copilot"]);
  expect(formatTurnUsage(turns[1]!, total)).toContain("session cost: $0.420000 (anthropic, USD) + 1 turn at an unknown price (copilot) over 2 turns\n");
  // Nothing priced at all reads as before.
  const none = sessionTotal([turn(1, "copilot", "gpt-4.1", null)]);
  expect(none.costs).toBeUndefined();
  expect(formatTurnUsage(turns[1]!, none)).toContain("session cost: unknown (1 turn at an unknown price, copilot) over 1 turn\n");
});

test("totals across sessions take each part of a switched session into its own provider's total", () => {
  const switched = summarise("/sessions/s1.jsonl", events([turn(1, "anthropic", "claude-sonnet-4-5", ANTHROPIC), turn(2, "copilot", "claude-sonnet-4.6", COPILOT)]), 0);
  const plain = summarise("/sessions/s2.jsonl", events([turn(1, "anthropic", "claude-sonnet-4-5", { ...ANTHROPIC, amount: 0.08 })]), 0);
  const partial = summarise("/sessions/s3.jsonl", events([turn(1, "anthropic", "claude-sonnet-4-5", ANTHROPIC), turn(2, "copilot", "gpt-4.1", null)]), 0);
  const { totals, unpriced } = costTotals([switched, plain, partial]);
  expect(totals.map((t) => t.text)).toEqual([
    "total: $0.920000 (anthropic, USD) over 3 sessions",
    "total: 3.000000 (copilot, credits) = $0.030000 (copilot, USD) over 1 session",
  ]);
  expect(unpriced.map((u) => u.text)).toEqual(["+ 1 turn at an unknown price (copilot) over 1 session, in no total above"]);
});

test("a turn with no price names the provider and model it has no price for, so a view can say why", () => {
  const summary = summarise("/sessions/s1.jsonl", events([turn(1, "anthropic", "claude-sonnet-4-5", ANTHROPIC), turn(2, "codex", "gpt-6.2-sol", null)]), 0);
  const report = costReport(summary);
  expect(report.turns[0]!.priceUnknown).toBeUndefined();
  expect(report.turns[1]!.priceUnknown).toEqual({ provider: "codex", model: "gpt-6.2-sol" });
  // A turn that got no response has no cost for another reason, and is not unpriced.
  const silent = costReport(summarise("/sessions/s2.jsonl", events([turn(1, "codex", "gpt-6.2-sol", null, { requests: 0 })]), 0));
  expect(silent.turns[0]!.priceUnknown).toBeUndefined();
});

test.each([
  ["claude-sonnet-5", 200, 20, 250, 1000],
  ["claude-sonnet-5.5", 200, 10, 250, 1000],
  ["gpt-5.4-nano", 20, 2, 0, 125],
])("Copilot prices %s from the published flat rates", (model, input, cacheRead, cacheWrite, output) => {
  expect(priceFor(loadPriceTable("copilot"), model)).toMatchObject({
    input, cacheRead, cacheWrite, output, unit: "credits", perTokens: 1_000_000, alsoIn: { USD: 0.01 },
  });
});

test.each([
  ["mai-code-2", [50, 2.5, 250], [100, 5, 500]],
  ["mai-code-2-flash", [5, 0.5, 25], [10, 1, 50]],
])("%s uses GitHub's published rates on either side of the promotion cutoff", (model, promo, standard) => {
  const table = loadPriceTable("copilot");
  for (const [date, rates] of [["2027-05-16", promo], ["2027-05-17", standard]] as const) {
    expect(priceFor(table, model, date)).toMatchObject({
      unit: "credits", perTokens: 1_000_000, alsoIn: { USD: 0.01 },
      input: rates[0], cacheRead: rates[1], output: rates[2], cacheWrite: 0,
    });
  }
});

test("Copilot's included gpt-4.1 is priced at nothing, not unknown", () => {
  const table = loadPriceTable("copilot");
  expect(priceFor(table, "gpt-4.1")).toMatchObject({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});
