import { afterAll, beforeAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TreeBudget } from "../src/budget-ledger.ts";

/**
 * The budgets' reading of other records (budget-ledger.ts): a record is read once and, as it grows,
 * only what was appended; one replaced is read again whole; every tree in the process shares what was
 * read; and a tree's members are found from each record's link to its chief alone.
 */

let home: string;
let sessions: string;
const saved = process.env.QM_HOME;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "qm-ledger-"));
  process.env.QM_HOME = home;
  sessions = join(home, "sessions");
  mkdirSync(sessions, { recursive: true });
});
afterAll(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

const now = () => new Date().toISOString();
let seq = 0;
const line = (event: Record<string, unknown>) => JSON.stringify({ seq: seq++, time: now(), ...event }) + "\n";
const start = (id: string, chief?: string) =>
  line({ type: "session_start", sessionId: id }) + (chief ? line({ type: "started_from", kind: "brief", chief, text: "brief" }) : line({ type: "user_message" }));
/** A turn of one request and one token; with the request it made, so a budget in requests counts it too. */
const request = (index: number) =>
  line({ type: "request", index, body: { padding: "x".repeat(200) } }) +
  line({ type: "turn_usage", turn: index, requests: 1, tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: null });
// In tokens and soft: a budget that tolerates an unreadable record (one in requests, or hard, does not).
const day = { session: null, tree: null, day: { amount: 100, unit: "tokens" } } as const;
const tree = { session: null, tree: { amount: 100, unit: "tokens" }, day: null } as const;
const spent = (budget: TreeBudget, id: string) => budget.state(id).scopes[0]!.spent;

test("a record that grows is counted as it grows, an unterminated last line when it reads, and a replaced record afresh", () => {
  const other = join(sessions, "20261201-000000-other1.jsonl");
  writeFileSync(other, start("20261201-000000-other1") + request(1));
  const budget = TreeBudget.for("me-1", day)!;
  budget.join("me-1", () => []);
  expect(spent(budget, "me-1")).toBe(1);
  appendFileSync(other, request(2) + request(3));
  expect(spent(budget, "me-1")).toBe(3);
  // Part of a line, as a writer stopped part-way: not counted, and counted once whole.
  const next = request(4);
  appendFileSync(other, next.slice(0, next.length - 20));
  expect(spent(budget, "me-1")).toBe(3);
  appendFileSync(other, next.slice(next.length - 20));
  expect(spent(budget, "me-1")).toBe(4);
  // A whole last line with no line break reads as an event.
  appendFileSync(other, request(5).trimEnd());
  expect(spent(budget, "me-1")).toBe(5);
  appendFileSync(other, "\n" + request(6));
  expect(spent(budget, "me-1")).toBe(6);
  // Another tree in the process reads the same.
  const second = TreeBudget.for("me-2", day)!;
  expect(spent(second, "me-2")).toBe(6);
  // Replaced by a shorter record: read again from the start.
  writeFileSync(other, start("20261201-000000-other1") + request(1));
  expect(spent(budget, "me-1")).toBe(1);
  rmSync(other);
});

test("a hard budget refuses to count past a damaged line, and is blocked by an unreadable last line", () => {
  const other = join(sessions, "20261201-000000-other2.jsonl");
  writeFileSync(other, start("20261201-000000-other2") + request(1) + "{not json\n");
  const hard = { session: null, tree: null, day: { amount: 100, unit: "requests", hard: true } } as const;
  const budget = TreeBudget.for("me-3", hard)!;
  expect(() => budget.state("me-3")).toThrow("Incomplete budget record");
  appendFileSync(other, request(2));
  expect(() => budget.state("me-3")).toThrow("damaged");
  // A soft budget leaves the damaged record out.
  const soft = TreeBudget.for("me-4", day)!;
  expect(spent(soft, "me-4")).toBe(0);
  rmSync(other);
});

test("a live handoff preserves both leads and their workers in the same tree after restart", () => {
  const original = "20261203-000000-chief1", next = "20261203-000001-chief2";
  const write = (id: string, body: string) => writeFileSync(join(sessions, id + ".jsonl"), body + request(1));
  write(original, start(original));
  write(next, line({ type: "session_start", sessionId: next }) + line({ type: "started_from", sessionId: original, liveLead: true }));
  write("20261203-000002-work01", start("20261203-000002-work01", original));
  write("20261203-000003-work02", start("20261203-000003-work02", next));
  write("20261203-000004-apart0", line({ type: "session_start", sessionId: "20261203-000004-apart0" }) +
    line({ type: "started_from", sessionId: next }));
  for (const id of [original, next]) expect(spent(TreeBudget.for(id, tree)!, id)).toBe(4);
});

test("a tree's ended workers are found by their link to their chief and counted, workers of workers too; other records are not", () => {
  const chief = "20261202-000000-chief0";
  writeFileSync(join(sessions, `${chief}.jsonl`), start(chief) + request(1));
  writeFileSync(join(sessions, "20261202-000001-work01.jsonl"), start("20261202-000001-work01", chief) + request(1) + request(2));
  writeFileSync(join(sessions, "20261202-000002-work02.jsonl"), start("20261202-000002-work02", "20261202-000001-work01") + request(1));
  writeFileSync(join(sessions, "20261202-000003-apart0.jsonl"), start("20261202-000003-apart0") + request(1) + request(2) + request(3));
  const budget = TreeBudget.for(chief, tree)!;
  budget.join(chief, () => []);
  expect(budget.state(chief).scopes.find((scope) => scope.scope === "tree")!.spent).toBe(3);
  // A worker started since, by another process, joins the tree at the next request.
  writeFileSync(join(sessions, "20261202-000004-work03.jsonl"), start("20261202-000004-work03", chief) + request(1));
  expect(budget.state(chief).scopes.find((scope) => scope.scope === "tree")!.spent).toBe(4);
});
