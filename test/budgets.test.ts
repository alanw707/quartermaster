import { TreeBudget } from "../src/budget-ledger.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { budgetProblem, budgetState, parseBudgetAnswer, type BudgetSettings } from "../src/budgets.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * Budgets (milestone twelve, ticket 03): `budgetState` pure, over a session's, a tree's and a day's
 * events; then real `qm run` sessions against the fake provider: a session over its budget pauses
 * before its next request and asks; a raise goes on, a stop ends the turn with nothing sent; a chief
 * whose tree reaches its budget pauses its workers too, asked once for the whole tree.
 */

const NONE: BudgetSettings = { session: null, tree: null, day: null };
const USD = (amount: number) => ({ amount, unit: "USD" });
const NOW = new Date("2026-12-12T12:00:00");

let at = 0;
function usage(cost: Record<string, unknown> | null, tokens = 1000, time = NOW): SessionEvent {
  return {
    seq: at++,
    time: time.toISOString(),
    type: "turn_usage",
    provider: "anthropic",
    model: "m",
    requests: 1,
    tokens: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 },
    cost,
  } as unknown as SessionEvent;
}
const usd = (amount: number) => ({ provider: "anthropic", unit: "USD", amount });
const raise = (scope: string, by: number, session = "s1", time = NOW) =>
  ({ seq: at++, time: time.toISOString(), type: "budget_decided", scope, session, unit: "USD", decision: "raise", by, limit: 0 }) as unknown as SessionEvent;

test("budgetState: each scope counts its own events in its unit, raises lift the limit, and reached is spent at or past it", () => {
  const session = [usage(usd(0.6)), usage(usd(0.5))];
  const worker = [usage(usd(2))];
  const other = [usage(usd(10))];
  const state = budgetState({ sessionId: "s1", session, tree: [session, worker], day: [session, worker, other] }, { session: USD(1), tree: USD(5), day: USD(20) }, NOW);
  expect(state.scopes.map((s) => [s.scope, s.spent, s.limit, s.reached])).toEqual([
    ["session", 1.1, 1, true],
    ["tree", 3.1, 5, false],
    ["day", 13.1, 20, false],
  ]);
  expect(state.reached?.scope).toBe("session");

  // A raise of the session's budget, recorded in its chief's record, counts for it and for no other session.
  const chief = [raise("session", 1)];
  const raised = budgetState({ sessionId: "s1", session, tree: [chief, session] }, { ...NONE, session: USD(1) }, NOW);
  expect(raised.scopes[0]).toMatchObject({ limit: 2, raised: 1, reached: false });
  expect(budgetState({ sessionId: "s2", session, tree: [chief, session] }, { ...NONE, session: USD(1) }, NOW).reached?.scope).toBe("session");
  expect(budgetState({ sessionId: "s1", session: [] }, NONE, NOW)).toEqual({ scopes: [] });
});

test("budgetState: notional never adds to billed, credits count in USD through alsoIn, unknown prices count apart in tokens", () => {
  const session = [
    usage(usd(1)),
    usage({ provider: "codex", unit: "USD", amount: 4, notional: true }),
    usage({ provider: "copilot", unit: "credits", amount: 50, alsoIn: [{ unit: "USD", amount: 0.5 }] }),
    usage(null, 12_000),
  ];
  const [billed] = budgetState({ sessionId: "s1", session }, { ...NONE, session: USD(10) }, NOW).scopes;
  expect(billed).toMatchObject({ spent: 1.5, apart: 1, unknown: { turns: 1, tokens: 12_000 }, reached: false });
  const [notional] = budgetState({ sessionId: "s1", session }, { ...NONE, session: { amount: 3, unit: "USD", notional: true } }, NOW).scopes;
  expect(notional).toMatchObject({ spent: 4, reached: true });
  // A token budget counts every turn, priced or not.
  const [tokens] = budgetState({ sessionId: "s1", session }, { ...NONE, session: { amount: 15_000, unit: "tokens" } }, NOW).scopes;
  expect(tokens).toMatchObject({ spent: 15_000, reached: true, unknown: { turns: 0, tokens: 0 } });
});

test("budgetState: a day budget counts only today's turns and raises", () => {
  const yesterday = new Date("2026-12-11T12:00:00");
  const day = [[usage(usd(5), 1000, yesterday), usage(usd(2)), raise("day", 3, "s1", yesterday)]];
  const [state] = budgetState({ sessionId: "s1", session: [], day }, { ...NONE, day: USD(2) }, NOW).scopes;
  expect(state).toMatchObject({ spent: 2, limit: 2, reached: true });
});

test("the answer and the setting: a positive amount raises, anything else stops; a budget is checked as a setting", () => {
  expect(parseBudgetAnswer("5")).toEqual({ decision: "raise", by: 5 });
  expect(parseBudgetAnswer("raise by 2.5")).toEqual({ decision: "raise", by: 2.5 });
  expect(parseBudgetAnswer("+$0.01")).toEqual({ decision: "raise", by: 0.01 });
  for (const no of ["s", "stop", "0", "-1", undefined, "n"]) expect(parseBudgetAnswer(no)).toEqual({ decision: "stop" });
  expect(budgetProblem(null)).toBeUndefined();
  expect(budgetProblem({ amount: 5, unit: "USD" })).toBeUndefined();
  expect(budgetProblem({ amount: 0, unit: "USD" })).toContain("above zero");
  expect(budgetProblem({ amount: 5, unit: "tokens", notional: true })).toContain("no \"notional\"");
  expect(budgetProblem(5)).toContain("is not a budget");
});

// ---------------------------------------------------------------------------
// Real sessions
// ---------------------------------------------------------------------------

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  await fake.stop();
  // The cleanup runs the rebuild check on every record (ADR-0013): a stopped request leaves it whole.
  box.cleanup();
});

const budgets = (value: Partial<BudgetSettings>) => writeFileSync(join(box.home, "config.json"), JSON.stringify({ budgets: value }));
// claude-sonnet-4-5: $3 input and $15 output per million tokens, so 1,000 in and 100 out is $0.0045.
const TURN = { input: 1000, output: 100 };
const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type);

test("a session over its budget pauses before its next request and asks; a raise goes on", async () => {
  budgets({ session: { amount: 0.004, unit: "USD" } });
  fake.script({ chunks: ["One."], usage: TURN }, { chunks: ["Two."], usage: TURN });
  const result = await box.run(RUN, "first\nsecond\n0.01\n", env);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Budget reached: the session's budget of $0.0040 is reached: $0.0045 spent. New requests are paused across the Session Tree.");
  expect(result.stdout).toContain("Raise it by how much (Enter for 0.004, s to stop)? (budget raised by $0.0100 to $0.0140)");
  expect(result.stdout).toContain("Two.");
  expect(fake.requests).toHaveLength(2);
  const [events] = box.records();
  expect(ofType(events!, "budget_reached")).toHaveLength(1);
  expect(ofType(events!, "budget_reached")[0]).toMatchObject({ scope: "session", unit: "USD", limit: 0.004, spent: 0.0045 });
  expect(ofType(events!, "budget_decided")[0]).toMatchObject({ scope: "session", decision: "raise", by: 0.01 });
  // The state rebuilds from the record: with the raise, the budget is no longer reached at the second request.
  expect(checkRecord(events!)).toEqual([]);
}, 60_000);

test("stop ends the turn with no request sent and no failure; the next message asks again", async () => {
  budgets({ session: { amount: 0.004, unit: "USD" } });
  fake.script({ chunks: ["One."], usage: TURN }, { chunks: ["Three."], usage: TURN });
  const result = await box.run(RUN, "first\nsecond\ns\nthird\n1\n", env);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("(stopped at the budget)");
  expect(result.stderr).toContain("qm: the turn stopped at the budget: no request was sent.");
  expect(result.stderr).not.toContain("qm: the provider");
  expect(result.stdout).toContain("Three.");
  // "second" was never sent; "third" was, after a raise.
  expect(fake.requests).toHaveLength(2);
  expect(JSON.stringify(fake.requests[1]!.json)).toContain("third");
  const [events] = box.records();
  expect(ofType(events!, "budget_decided").map((e) => e.decision)).toEqual(["stop", "raise"]);
  expect(ofType(events!, "budget_reached")).toHaveLength(2);
}, 60_000);

test("a chief whose tree reaches its budget pauses its workers too: asked once, a stop ends every turn of the tree", async () => {
  budgets({ tree: { amount: 0.004, unit: "USD" } });
  fake.script({
    chunks: [],
    toolUse: { id: "call_budget", name: "delegate", input: { jobs: [{ brief: "BUDGET-ONE: look at a." }, { brief: "BUDGET-TWO: look at b." }] } },
    usage: TURN,
  });
  const result = await box.run(RUN, "split it\ns\n", env);
  expect(result.code).toBe(0);
  // One question for the whole tree, on the chief's client.
  expect(result.stdout.match(/Budget reached: the Session Tree's budget/g)).toHaveLength(1);
  expect(result.stdout).toContain("(stopped at the budget)");
  // Neither worker sent a request, nor did the chief after its delegate call: only the chief's first.
  expect(fake.requests).toHaveLength(1);
  expect(result.stderr).toMatch(/qm: worker 1 was stopped at the budget and reported/);
  expect(result.stderr).toMatch(/qm: worker 2 was stopped at the budget and reported/);
  expect(result.stderr).toContain("qm: the turn stopped at the budget: no request was sent.");

  const records = box.records();
  const isWorker = (events: SessionEvent[]) => events.some((e) => e.type === "started_from" && e.kind === "brief");
  const chief = records.find((events) => !isWorker(events))!;
  const workers = records.filter(isWorker);
  expect(workers).toHaveLength(2);
  expect(ofType(chief, "budget_decided")).toHaveLength(1);
  expect(ofType(chief, "budget_decided")[0]).toMatchObject({ scope: "tree", decision: "stop" });
  // The worker that reached it recorded so; each worker's report says it stopped at the budget.
  expect(workers.flatMap((w) => ofType(w, "budget_reached")).length).toBeGreaterThanOrEqual(1);
  for (const worker of workers) expect(String(ofType(worker, "worker_report")[0]!.text)).toContain("Stopped at a budget");
  // Rebuilt from the tree's records, the tree's budget is reached: $0.0045 of $0.004.
  const state = budgetState({ sessionId: String(chief[0]!.sessionId), session: chief, tree: records }, { ...NONE, tree: USD(0.004) });
  expect(state.reached).toMatchObject({ scope: "tree", spent: 0.0045 });
}, 60_000);

test("calendar month excludes earlier months and counts each recorded request exactly once", () => {
  const request = (day: string) => ({ type: "request", time: new Date(day + "T12:00:00").toISOString() });
  const day = [[request("2026-11-30"), request("2026-12-01"), request("2026-12-12"), usage(usd(2))]];
  const limit = { amount: 2, unit: "requests" };
  const result = budgetState({ sessionId: "s1", session: [], day }, { ...NONE, day: limit, month: limit }, NOW);
  expect(result.scopes.map(s => [s.scope, s.spent, s.reached])).toEqual([["day", 1, false], ["month", 2, true]]);
});

test("one request stops the next dispatch in a multi-step turn", async () => {
  budgets({ tree: { amount: 1, unit: "requests" } });
  fake.script({ chunks: [], toolUse: { id: "call1", name: "ls", input: {} } }, { chunks: ["No second dispatch"] });
  const result = await box.run(RUN, "list files\nstop\n", env);
  expect(fake.requests).toHaveLength(1);
  expect(result.stdout).toContain("budget of 1 request is reached");
  expect(box.records()[0]!.filter(e => e.type === "request")).toHaveLength(1);
});

test("two workers cannot reserve the last request together", async () => {
  const ledger = TreeBudget.for("chief", { ...NONE, tree: { amount: 1, unit: "requests" } })!;
  ledger.join("left", () => []);
  ledger.join("right", () => []);
  const allowed = await Promise.all(["left", "right"].map(id => ledger.check(id, () => {})));
  expect(allowed).toEqual([true, false]);
  ledger.dispatched("left");
  ledger.join("left", () => [{ type: "request" }]);
  expect(ledger.state("chief").reached?.spent).toBe(1);
});
