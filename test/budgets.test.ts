import { TreeBudget } from "../src/budget-ledger.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ceilingFor, type RequestCeiling, budgetProblem, budgetState, parseBudgetAnswer, type BudgetSettings } from "../src/budgets.ts";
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

const originalHome = process.env.QM_HOME;
beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  process.env.QM_HOME = box.home;
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  if (originalHome === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = originalHome;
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

test("ceiling reserves cache writes, supports credits and never guesses a missing or notional price", () => {
  const price = { unit: "credits", input: 1, cacheRead: 0.1, cacheWrite: 2, output: 5, perTokens: 100, alsoIn: { USD: 0.01 } };
  const quote = ceilingFor(100, 10, price);
  expect(quote).toMatchObject({ tokens: 110, cost: { amount: 2.5 } });
  const settings = { ...NONE, tree: { ...USD(0.025), hard: true } };
  const state = (maximum: RequestCeiling) => budgetState({ sessionId: "x", session: [] }, settings, NOW, maximum);
  expect(state(quote).scopes[0]).toMatchObject({ next: 0.025, reached: false, spent: 0 });
  expect(state(ceilingFor(100, 10, { ...price, notional: true })).reached?.blocked).toContain("price");
  expect(state(ceilingFor(100, 10, { ...price, output: -1 })).reached?.blocked).toContain("price");
  expect(state(ceilingFor(null, 10, price)).reached?.blocked).toContain("ceiling");
  expect(budgetProblem({ ...USD(1), hard: "yes" })).toContain("hard");
});

test("two workers share the final token or monetary reservation before either request finishes", async () => {
  for (const limit of [{ amount: 100, unit: "tokens" }, USD(1)]) {
    const ledger = TreeBudget.for("chief", { ...NONE, tree: { ...limit, hard: true } })!;
    const quote = { tokens: 60, cost: usd(0.6) };
    let reached;
    const allowed = await Promise.all(["left", "right"].map(id => ledger.check(id, state => { reached = state; }, undefined, quote)));
    expect(allowed).toEqual([true, false]);
    expect(reached).toMatchObject({ spent: 0, next: limit.amount * 0.6, reserved: limit.amount * 0.6 });
  }
});

test("a hard ceiling stops before the first dispatch, with the reason and separate actual spend", async () => {
  budgets({ tree: { ...USD(0.01), hard: true } });
  const run = await box.run(RUN, "go\nstop\n", env);
  expect(run.stdout).toContain("The next request needs up to");
  expect(fake.requests).toHaveLength(0);
  expect(ofType(box.records()[0]!, "budget_reached")[0]).toMatchObject({ spent: 0, next: expect.any(Number) });
});

test("an unknown price or ceiling stops without asking for an ineffective raise", async () => {
  budgets({ tree: { ...USD(100), hard: true } });
  const run = await box.run([...RUN.slice(0, -1), "unlisted-model"], "go\n", env);
  expect(run.stderr).toContain("token ceiling is unknown");
  expect(run.stdout).not.toContain("Raise it");
  expect(fake.requests).toHaveLength(0);
});

test("a metered reply releases the reserve without double counting after turn_usage", async () => {
  const tree = { ...USD(50), hard: true };
  budgets({ tree });
  fake.script({ chunks: [], toolUse: { id: "c", name: "ls", input: {} }, usage: TURN }, { chunks: ["Done."], usage: TURN });
  await box.run(RUN, "go\n", env);
  expect(fake.requests).toHaveLength(2);
  const events = box.records()[0]!;
  const settled = ofType(events, "budget_settled");
  expect(settled).toHaveLength(2);
  expect(settled.every(e => e.release)).toBe(true);
  const state = (session: SessionEvent[]) => budgetState({ sessionId: "x", session }, { ...NONE, tree }).scopes[0]!;
  expect(state(events.slice(0, events.indexOf(settled[0]!))).reserved).toBeGreaterThan(0);
  expect(state(events.slice(0, events.indexOf(settled[0]!) + 1)).spent).toBeCloseTo(0.0045, 8);
  expect(state(events).reserved).toBeUndefined();
  expect(state(events).spent).toBeCloseTo(0.009, 8);
});

test("a rate-limit retry cannot consume an unapproved second request", async () => {
  budgets({ tree: { amount: 1, unit: "requests" } });
  fake.script({ chunks: [], status: 429, errorType: "rate_limit_error", errorMessage: "limit" }, { chunks: ["must not arrive"] });
  const run = await box.run(RUN, "go\nstop\n", { ...env, QM_MAX_RETRIES: "1", QM_RETRY_BASE_MS: "0" });
  expect(fake.requests).toHaveLength(1);
  expect(run.stderr).toContain("before retrying");
  const events = box.records()[0]!;
  expect(ofType(events, "request")).toHaveLength(1);
  expect(ofType(events, "request_failed")).toHaveLength(1);
  expect(ofType(events, "budget_decided")).toHaveLength(1);
});

test("independent CLI trees cannot spend a shared daily request twice", async () => {
  budgets({ day: { unit: "requests", amount: 1 } });
  fake.script({ chunks: ["allowed"] }, { chunks: ["extra"] });
  const results = await Promise.all(["left", "right"].map(name => box.run(RUN, name + "\n", env)));
  expect(fake.requests).toHaveLength(1);
  expect(results.filter(r => r.stderr.includes("stopped at the budget"))).toHaveLength(1);
});

test("a monthly hold is visible in another CLI process and becomes measured usage after the response", async () => {
  budgets({ month: { ...USD(2), hard: true } });
  fake.script({ chunks: ["busy", " done"], holdLast: true, usage: TURN }, { chunks: ["next"], usage: TURN });
  const first = box.run(RUN, "first\n", env);
  try {
    for (const end = Date.now() + 10_000; !fake.requests.length; await Bun.sleep(10)) {
      if (Date.now() > end) throw Error("no first dispatch");
    }
    const second = await box.run(RUN, "second\nstop\n", env);
    expect(fake.requests).toHaveLength(1);
    expect(second.stdout).toContain("this month's limit");
    expect(second.stdout).toContain("$1.71 reserved");
  } finally {
    fake.release();
    await first;
  }
  const third = await box.run(RUN, "third\n", env);
  expect(third.stdout).toContain("next");
  expect(fake.requests).toHaveLength(2);
}, 30_000);

test("a missing usage report keeps the ceiling, and empty input never increases a hard limit", async () => {
  budgets({ tree: { ...USD(2), hard: true } });
  fake.script({ chunks: ["local estimate"], usage: null }, { chunks: ["over limit"] });
  const run = await box.run(RUN, "first\nsecond\n\n", env);
  expect(fake.requests).toHaveLength(1);
  expect(run.stdout).toContain("press Enter to stop");
  const events = box.records()[0]!;
  expect(ofType(events, "budget_settled")[0]?.release).toBe(false);
  expect(ofType(events, "budget_decided")[0]?.decision).toBe("stop");
});

test("a rejected attempt releases its monetary hold before a permitted retry", async () => {
  budgets({ session: { ...USD(2), hard: true } });
  fake.script({ chunks: [], status: 429, errorType: "rate_limit_error", errorMessage: "limit" }, { chunks: ["retried"], usage: TURN });
  const run = await box.run(RUN, "go\n", { ...env, QM_MAX_RETRIES: "1", QM_RETRY_BASE_MS: "0" });
  expect(run.stdout).toContain("retried");
  const events = box.records()[0]!;
  expect(ofType(events, "budget_reserved")).toHaveLength(2);
  expect(ofType(events, "budget_settled").map(e => e.release)).toEqual([true, true]);
  expect(ofType(events, "request")).toHaveLength(2);
});

for (const scope of ["tree", "day", "month"] as const) {
  test(`concurrent chief and worker continuations share the final ${scope} request`, async () => {
    budgets({ [scope]: { amount: 4, unit: "requests" } });
    fake.script(
      { chunks: [], toolUse: { id: "count", name: "delegate", input: { jobs: [{ brief: "Count the lines.", access: "read" }] } } },
      { chunks: ["Counted."] }, { chunks: ["Chief finished."] },
      { chunks: ["Final request."] }, { chunks: ["Must not arrive."] },
    );
    await box.run(RUN, "Delegate a count.\n", env);
    expect(fake.requests).toHaveLength(3);
    const records = box.records();
    expect(records).toHaveLength(2);
    const results = await Promise.all(records.map(events =>
      box.run(["run", "--continue", String(events[0]!.sessionId)], "Count again.\n", env)));
    expect(fake.requests).toHaveLength(4);
    expect(results.filter(result => result.stderr.includes("stopped at the budget"))).toHaveLength(1);
    const stops = box.records().flatMap(events => ofType(events, "budget_reached"));
    expect(stops).toHaveLength(1);
    expect(stops[0]?.scope).toBe(scope);
    // The winning process may have a durable reservation or already have dispatched.
    expect(Number(stops[0]?.spent) + Number(stops[0]?.reserved ?? 0)).toBe(4);
  });
}

test("a live chief refreshes an ended worker after another process spends the last tree request", async () => {
  budgets({ tree: { amount: 4, unit: "requests" } });
  fake.script(
    { chunks: [], toolUse: { id: "read", name: "delegate", input: { jobs: [{ brief: "Count lines.", access: "read" }] } } },
    { chunks: ["Counted."] }, { chunks: ["Chief", " done."], holdLast: true },
    { chunks: ["Continued."] }, { chunks: ["Unexpected fifth request."] },
  );
  const chief = box.run(RUN, "delegate\ncontinue\n", env);
  try {
    for (const deadline = Date.now() + 15000; fake.requests.length < 3; await Bun.sleep(25)) {
      if (Date.now() > deadline) throw new Error("worker did not finish");
    }
    const worker = box.records().find(events => events.some(e => e.type === "started_from" && e.kind === "brief"))!;
    const resumed = await box.run(["run", "--continue", String(worker[0]!.sessionId)], "count again\n", env);
    expect(resumed.code).toBe(0);
    expect(fake.requests).toHaveLength(4);
  } finally {
    fake.release();
  }
  expect((await chief).stderr).toContain("stopped at the budget");
  expect(fake.requests).toHaveLength(4);
});
