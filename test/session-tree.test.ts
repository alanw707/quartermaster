import { expect, test } from "bun:test";
import { briefTitle, summarise, workerLink, type SessionSummary } from "../src/sessions.ts";
import type { SessionEvent } from "../src/record.ts";
import { flatten, sessionTree, treeOf, workerCount, type TreeSession } from "../src/workers/tree.ts";
import { treeCostText, treeReportOf } from "../src/workers/tree-cost.ts";
import { treeByFolder, workersOfCall, workersWords, type TreeEntry } from "../ui/state/session-tree.ts";

// The Session Tree (milestone ten, ticket 07): pure, from summaries alone.

const s = (id: string, chief?: string, job?: number, started?: string): TreeSession => ({
  id,
  ...(started ? { started } : {}),
  ...(chief ? { brief: { chief, job: job ?? 1 } } : {}),
});
const shape = (nodes: ReturnType<typeof sessionTree>): unknown => nodes.map((n) => (n.workers.length ? { [n.session.id]: shape(n.workers) } : n.session.id));

test("workers nest under their chief, in the order they started; other sessions are roots in the order given", () => {
  const sessions = [s("w2", "c", 2, "2026-12-11T10:00:01Z"), s("w1", "c", 1, "2026-12-11T10:00:01Z"), s("c"), s("other"), s("w3", "c", 1, "2026-12-11T11:00:00Z")];
  expect(shape(sessionTree(sessions))).toEqual([{ c: ["w1", "w2", "w3"] }, "other"]);
});

test("a later job whose worktree opens first precedes the slower job in the tree", () => {
  const sessions = [s("chief"), s("first", "chief", 1, "2026-12-12T10:00:00.015Z"), s("second", "chief", 2, "2026-12-12T10:00:00.014Z")];
  expect(shape(sessionTree(sessions))).toEqual([{ chief: ["second", "first"] }]);
});

test("a worker's own workers nest again; flatten is depth first and counts every worker", () => {
  const tree = sessionTree([s("c"), s("w", "c"), s("ww", "w")]);
  expect(shape(tree)).toEqual([{ c: [{ w: ["ww"] }] }]);
  expect(flatten(tree[0]!).map((e) => [e.node.session.id, e.depth])).toEqual([["c", 0], ["w", 1], ["ww", 2]]);
  expect(workerCount(tree[0]!)).toBe(2);
});

test("a worker whose chief's record is missing is a root; a Handoff's successor is never a worker", () => {
  const handoff = { id: "next", from: "c" } as TreeSession;
  expect(shape(sessionTree([s("c"), handoff, s("orphan", "gone")]))).toEqual(["c", "next", "orphan"]);
});

test("a loop of chiefs, which only a hand-edited record can make, is cut: every session is placed once", () => {
  const tree = sessionTree([s("a", "b"), s("b", "a"), s("self", "self")]);
  expect(shape(tree)).toEqual([{ a: ["b"] }, "self"]);
});

test("treeOf finds the whole tree from any of its sessions", () => {
  const sessions = [s("c"), s("w", "c"), s("ww", "w"), s("x")];
  expect(treeOf(sessions, "ww")!.session.id).toBe("c");
  expect(treeOf(sessions, "x")!.workers).toEqual([]);
  expect(treeOf(sessions, "nope")).toBeUndefined();
});

/** A record's events: a start, a worker's started_from when `chief` is given, and one priced turn. */
function summary(id: string, cost: { provider: string; unit: string; amount: number; notional?: true }, chief?: string): SessionSummary {
  const events = [
    { type: "session_start", sessionId: id, time: `2026-12-11T10:00:0${id.length}Z`, cwd: "C:\\work", provider: cost.provider, model: "m" },
    ...(chief ? [{ type: "started_from", kind: "brief", chief, toolCallId: "call_1", job: id.length, text: "You are a worker.\n\n## Brief\n\nFind JOB-X.\nMore." }] : []),
    {
      type: "turn_usage",
      turn: 1,
      provider: cost.provider,
      model: "m",
      requests: 1,
      countedLocally: false,
      tokens: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0 },
      price: null,
      cost,
      ...(cost.notional ? { notional: true } : {}),
    },
    { type: "session_end", reason: chief ? "reported" : "user_exit" },
  ] as unknown as SessionEvent[];
  return summarise(`${id}.jsonl`, events, 0);
}

test("a worker's summary carries its link and its brief's first line as its title", () => {
  const worker = summary("w1", { provider: "anthropic", unit: "USD", amount: 1 }, "c");
  expect(worker.brief).toEqual({ chief: "c", toolCallId: "call_1", job: 2 });
  expect(worker.title).toBe("Find JOB-X.");
  expect(summary("c", { provider: "anthropic", unit: "USD", amount: 1 }).brief).toBeUndefined();
  expect(workerLink({ type: "started_from", sessionId: "a", text: "x" } as unknown as SessionEvent)).toBeUndefined();
  expect(briefTitle("No brief heading here.")).toBeUndefined();
});

test("the tree's cost: each session's, and totals per provider and unit, notional never added to billed", () => {
  const summaries = [
    summary("c", { provider: "anthropic", unit: "USD", amount: 0.5 }),
    summary("w1", { provider: "anthropic", unit: "USD", amount: 0.25 }, "c"),
    summary("w22", { provider: "codex", unit: "USD", amount: 0.1, notional: true }, "c"),
    summary("w333", { provider: "copilot", unit: "credits", amount: 3 }, "c"),
    summary("elsewhere", { provider: "anthropic", unit: "USD", amount: 9 }),
  ];
  const report = treeReportOf(summaries, "w22");
  expect(report.root).toBe("c");
  expect(report.sessions.map((r) => [r.session.id, r.depth])).toEqual([["c", 0], ["w1", 1], ["w22", 1], ["w333", 1]]);
  const totals = report.totals.map((t) => [t.provider, t.unit, t.notional, t.cost.amount, t.sessions]);
  expect(totals).toEqual([
    ["anthropic", "USD", false, 0.75, 2],
    ["codex", "USD", true, 0.1, 1],
    ["copilot", "credits", false, 3, 1],
  ]);
  const text = treeCostText(report);
  expect(text).toContain("Session Tree of c: the chief and 3 workers");
  expect(text).toMatch(/\n  worker +w22 +3 +codex/);
  expect(text).toContain("Session Tree of 4 sessions, by provider and unit:");
  expect(text).not.toContain("elsewhere");
});

const entry = (id: string, extra: Partial<TreeEntry> = {}): TreeEntry => ({ id, cwd: "C:\\a", ...extra });

test("the sidebar's tree: a worker stays under its chief whatever folder it works in; the count says how many run", () => {
  const entries = [
    entry("3-w2", { cwd: "C:\\wt", brief: { chief: "1-c", toolCallId: "t", job: 2 }, live: { status: "running", busy: true } }),
    entry("2-w1", { brief: { chief: "1-c", toolCallId: "t", job: 1 } }),
    entry("1-c"),
  ];
  const groups = treeByFolder(entries);
  expect(groups.map((g) => [g.folder, g.nodes.map((n) => n.session.id)])).toEqual([["C:\\a", ["1-c"]]]);
  const chief = groups[0]!.nodes[0]!;
  expect(chief.workers.map((w) => w.session.id)).toEqual(["2-w1", "3-w2"]);
  expect(workersWords(chief)).toBe("2 workers, 1 running");
  expect(workersOfCall(entries, "1-c", "t").map((e) => e.id)).toEqual(["2-w1", "3-w2"]);
  expect(workersOfCall(entries, "1-c", "other")).toEqual([]);
});
