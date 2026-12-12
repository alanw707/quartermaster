import { afterAll, beforeAll, expect, test } from "bun:test";
import { readEvents } from "../src/record.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox } from "./harness.ts";

/**
 * The Session Tree's cost (milestone ten, ticket 07): a real chief that delegates two jobs through
 * `qm run` and the fake provider, so the chief's and both workers' records are real; then
 * `qm cost <session> --tree` and `qm serve`'s summaries and `GET /api/sessions/:id/tree`.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
let box: Sandbox;
let chief: string;
let workers: string[];

beforeAll(async () => {
  box = sandbox();
  const fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], KEY + "\n");
    // claude-sonnet-4-5: $3 input and $15 output per million tokens.
    fake.script(
      {
        chunks: [],
        toolUse: { id: "call_tree", name: "delegate", input: { jobs: [{ brief: "TREE-ONE: look at a." }, { brief: "TREE-TWO: look at b." }] } },
        usage: { input: 1000, output: 100 }, // chief: $0.004500, with its last turn's request below
      },
      { chunks: ["One done."], match: "TREE-ONE", usage: { input: 2000, output: 100 } }, // $0.007500
      { chunks: ["Two done."], match: "TREE-TWO", usage: { input: 3000, output: 100 } }, // $0.010500
      { chunks: ["Both reported."], usage: { input: 1000, output: 100 } }, // chief: + $0.004500
    );
    const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], "split it\n", { QM_ANTHROPIC_BASE_URL: fake.url });
    expect(result.code).toBe(0);
  } finally {
    await fake.stop();
  }
  const records = box.records();
  const startedFrom = (events: ReturnType<typeof readEvents>) => events.find((e) => e.type === "started_from");
  const idOf = (events: ReturnType<typeof readEvents>) => String(events.find((e) => e.type === "session_start")!.sessionId);
  const chiefRecord = records.find((events) => startedFrom(events) === undefined)!;
  chief = idOf(chiefRecord);
  workers = records
    .filter((events) => startedFrom(events)?.kind === "brief")
    .sort((a, b) => Number(startedFrom(a)!.job) - Number(startedFrom(b)!.job))
    .map(idOf);
  expect(workers).toHaveLength(2);
}, 60_000);

afterAll(() => box.cleanup());

test("qm cost <session> --tree: the chief and each worker, indented, and the tree's total per unit, from the chief or a worker", async () => {
  const result = await box.run(["cost", chief, "--tree"]);
  expect(result.code).toBe(0);
  const lines = result.stdout.split("\n");
  expect(lines[0]).toBe(`Session Tree of ${chief}: the chief and 2 workers`);
  const row = (id: string) => lines.slice(1).find((line) => line.includes(id)) ?? "";
  expect(row(chief)).toMatch(/^chief +\S+ +- +anthropic +claude-sonnet-4-5 +1 +\$0\.009000 \(anthropic, USD\) +ended$/);
  expect(row(workers[0]!)).toMatch(/^  worker +\S+ +1 +anthropic +claude-sonnet-4-5 +1 +\$0\.007500 \(anthropic, USD\) +ended$/);
  expect(row(workers[1]!)).toMatch(/^  worker +\S+ +2 +anthropic +claude-sonnet-4-5 +1 +\$0\.010500 \(anthropic, USD\) +ended$/);
  expect(result.stdout).toContain("Session Tree of 3 sessions, by provider and unit:\ntotal: $0.027000 (anthropic, USD) over 3 sessions\n");

  // From a worker: the same tree.
  expect((await box.run(["cost", workers[1]!, "--tree"])).stdout).toBe(result.stdout);
  // --chain and --tree together are refused.
  const both = await box.run(["cost", chief, "--tree", "--chain"]);
  expect(both.code).not.toBe(0);
  expect(both.stderr).toContain("usage: qm cost <session> [--chain | --tree]");
});

test("qm serve: the summaries carry each worker's link to its chief, and GET /api/sessions/:id/tree gives the same figures as qm cost --tree", async () => {
  const core = await serve(box);
  try {
    const list = await core.json("/api/sessions");
    const entry = (id: string) => list.sessions.find((s: any) => s.id === id);
    expect(entry(chief).brief).toBeUndefined();
    expect(entry(workers[0]!).brief).toEqual({ chief, toolCallId: "call_tree", job: 1 });
    expect(entry(workers[1]!).brief).toEqual({ chief, toolCallId: "call_tree", job: 2 });
    // A worker is titled by its brief, not by the framing every worker starts with.
    expect(entry(workers[0]!).title).toBe("TREE-ONE: look at a.");
    expect(entry(workers[0]!).endReason).toBe("reported");

    const tree = await core.json(`/api/sessions/${workers[0]}/tree`);
    expect(tree.root).toBe(chief);
    expect(tree.sessions.map((s: any) => [s.session.id, s.depth])).toEqual([[chief, 0], [workers[0], 1], [workers[1], 1]]);
    expect(tree.totals).toHaveLength(1);
    expect(tree.totals[0]).toMatchObject({ provider: "anthropic", unit: "USD", notional: false, sessions: 3 });
    const cli = (await box.run(["cost", chief, "--tree"])).stdout;
    expect(cli).toContain(tree.totals[0].text);
    for (const s of tree.sessions) expect(cli).toContain(s.total.costText);

    const events = await core.json("/api/sessions/none-such/tree").catch((error: Error) => error);
    expect(String(events)).toContain("404");
  } finally {
    await core.stop();
  }
});
