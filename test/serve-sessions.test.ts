import { listEntry, summarise } from "../src/sessions.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { titleOf } from "../src/sessions.ts";
import { liveStatus } from "../src/serve/live-sessions.ts";

/**
 * Past sessions through `qm serve`: the list, one session's exchange and
 * its cost table, on records made by real `qm run` sessions against the fake
 * provider. Figures must equal what `qm sessions` and `qm cost` print.
 */

test("a live session's status reads the runner's phase, and busy from its turn and running workers", () => {
  // busy is the live session's own: a turn runs, or one of its workers does (`Session.workers`).
  expect(liveStatus({ busy: true, phase: { kind: "idle" }, writing: false })).toEqual({ status: "running", busy: true });
  expect(liveStatus({ busy: false, phase: { kind: "turn", turnStartedAt: 1 }, writing: true })).toEqual({ status: "running", busy: false, writing: true });
  const waiting = (awaiting: any) => liveStatus({ busy: true, phase: { kind: "awaiting", awaiting, during: "turn" }, writing: false });
  expect(waiting({ kind: "permission", toolCallId: "t1" })).toEqual({ status: "waiting", busy: true, waitingFor: { kind: "permission" } });
  expect(waiting({ kind: "budget" })).toEqual({ status: "waiting", busy: true, waitingFor: { kind: "budget" } });
  expect(waiting({ kind: "dialog", dialogId: "d1", by: "ext" })).toEqual({ status: "waiting", busy: true, waitingFor: { kind: "dialog", by: "ext" } });
  expect(waiting({ kind: "gate", workflow: "w", stage: "s" })).toEqual({ status: "waiting", busy: true, waitingFor: { kind: "gate", workflow: "w", stage: "s" } });
});

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 in prices/anthropic.json: $3 input, $15 output, $0.30
// cached-read and $3.75 cache-write per million tokens.
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
const UNPRICED = ["run", "--provider", "anthropic", "--model", "claude-not-in-the-table"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

/** Run a whole session and return its id. */
async function session(args: string[], input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(args, input, env);
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

const fileOf = (id: string) => join(box.home, "sessions", `${id}.jsonl`);
const rowOf = (output: string, id: string) => output.split("\n").find((line) => line.includes(id)) ?? "";

test("the session list has each session's start, provider, model, folder, turns and cost, as qm sessions prints them", async () => {
  fake.script(
    { chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } },
    { chunks: ["Two."], usage: { input: 2000, output: 120 } },
    { chunks: ["Three."], usage: { input: 500, output: 50 } },
  );
  const first = await session(SONNET, "alpha\nbeta\n");
  const second = await session(UNPRICED, "gamma\n");
  const printed = (await box.run(["sessions"])).stdout;

  core = await serve(box);
  const list = await core.json("/api/sessions");

  // Newest first.
  expect(list.sessions.map((s: any) => s.id)).toEqual([second, first]);
  const [unpriced, priced] = list.sessions;
  const startedAt = JSON.parse(readFileSync(fileOf(first), "utf8").split("\n")[0]!).time;
  expect(priced).toMatchObject({
    id: first,
    started: startedAt,
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    cwd: box.work,
    turns: 2,
    // Titled by the first line of its first message.
    title: "alpha",
    status: "ended",
    endReason: "user_exit",
    // 0.008655 + 0.0078
    costText: "$0.016455 (anthropic, USD)",
    cost: { provider: "anthropic", unit: "USD" },
  });
  expect(priced.cost.amount).toBeCloseTo(0.016455, 9);
  expect(rowOf(printed, first)).toContain(priced.costText);

  expect(unpriced).toMatchObject({ id: second, model: "claude-not-in-the-table", turns: 1, cost: null, costText: "unknown (1 turn at an unknown price, anthropic)" });
  expect(rowOf(printed, second)).toContain(unpriced.costText);

  // Totals are kept apart by provider, unit and notional, with the text qm sessions prints.
  expect(list.totals).toHaveLength(1);
  expect(list.totals[0]).toMatchObject({ provider: "anthropic", unit: "USD", notional: false, sessions: 1 });
  expect(list.totals[0].cost.amount).toBeCloseTo(0.016455, 9);
  expect(printed).toContain(list.totals[0].text);
  expect(list.unpriced).toEqual([{ provider: "anthropic", sessions: 1, turns: 1, text: "+ 1 turn at an unknown price (anthropic) over 1 session, in no total above" }]);
  expect(printed).toContain(list.unpriced[0].text);
}, 30_000);

test("a session whose only turn was rejected shows no usage in the app's list and is in no total, as in qm sessions", async () => {
  fake.script(failure({ status: 400, errorType: "invalid_request_error", errorMessage: "The model is not supported." }));
  const id = await session(SONNET, "hello\n");
  const printed = (await box.run(["sessions"])).stdout;

  core = await serve(box);
  const list = await core.json("/api/sessions");

  expect(list.sessions).toHaveLength(1);
  expect(list.sessions[0]).toMatchObject({ id, turns: 1, cost: null, costText: "no usage" });
  expect(rowOf(printed, id)).toContain(list.sessions[0].costText);
  expect(list.totals).toEqual([]);
  expect(list.unpriced).toEqual([]);
}, 30_000);

test("with no sessions the list is empty", async () => {
  core = await serve(box);
  const list = await core.json("/api/sessions");
  expect(list.sessions).toEqual([]);
  expect(list.totals).toEqual([]);
});

test("a session's exchange has its messages, replies, tool calls and results and permissions, in order", async () => {
  fake.script(
    { chunks: ["Making it."], toolUse: { id: "toolu_w1", name: "write", input: { path: "new.txt", content: "fresh\n" } }, usage: { input: 1000, output: 200 } },
    { chunks: ["Written."], usage: { input: 1300, output: 20 } },
  );
  const id = await session([...SONNET, "--permissions", "ask"], "make the file\ny\n");

  core = await serve(box);
  const body = await core.json(`/api/sessions/${id}`);

  expect(body.session).toMatchObject({ id, provider: "anthropic", model: "claude-sonnet-4-5", turns: 1, status: "ended" });
  expect(body.notice).toBeUndefined();
  const items = body.exchange;
  expect(items.map((i: any) => i.kind)).toEqual([
    "user", "reply", "tool_call", "permission", "tool_result", "reply", "turn_usage", "session_end",
  ]);
  expect(items[0]).toMatchObject({ kind: "user", text: "make the file" });
  expect(items[1]).toMatchObject({ kind: "reply", text: "Making it." });
  expect(items[2]).toMatchObject({ kind: "tool_call", toolCallId: "toolu_w1", name: "write", arguments: { path: "new.txt", content: "fresh\n" } });
  expect(items[3]).toMatchObject({ kind: "permission", toolCallId: "toolu_w1", name: "write", decision: "allowed", by: "user" });
  expect(items[4]).toMatchObject({ kind: "tool_result", toolCallId: "toolu_w1", name: "write", isError: false });
  expect(items[4].text.length).toBeGreaterThan(0);
  expect(items[5]).toMatchObject({ kind: "reply", text: "Written." });
  // (2300*3 + 220*15) / 1e6
  expect(items[6]).toMatchObject({ kind: "turn_usage", turn: 1, costText: "$0.010200 (anthropic, USD)" });
  expect(items[7]).toMatchObject({ kind: "session_end", reason: "user_exit" });
  for (const item of items) expect(typeof item.time).toBe("string");
}, 30_000);

test("a session's cost table has the same rows and figures as qm cost", async () => {
  fake.script(
    { chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } },
    { chunks: ["Two."], usage: { input: 2000, output: 120 } },
  );
  const id = await session(SONNET, "alpha\nbeta\n");
  const printed = (await box.run(["cost", id])).stdout.split("\n");

  core = await serve(box);
  const table = await core.json(`/api/sessions/${id}/cost`);

  expect(table.session).toMatchObject({ id, provider: "anthropic", model: "claude-sonnet-4-5" });
  expect(table.turns).toHaveLength(2);
  expect(table.turns[0]).toMatchObject({
    turn: 1,
    tokens: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 },
    costText: "$0.008655 (anthropic, USD)",
    cost: { provider: "anthropic", unit: "USD" },
  });
  expect(table.turns[1]).toMatchObject({ turn: 2, tokens: { input: 2000, output: 120, cacheRead: 0, cacheWrite: 0 }, costText: "$0.007800 (anthropic, USD)" });
  expect(table.total).toMatchObject({ tokens: { input: 3000, output: 320, cacheRead: 5100, cacheWrite: 300 }, costText: "$0.016455 (anthropic, USD)" });
  expect(table.notes).toEqual([]);

  expect(printed.find((l) => /^\s*1\s/.test(l))).toContain(table.turns[0].costText);
  expect(printed.find((l) => /^\s*2\s/.test(l))).toContain(table.turns[1].costText);
  expect(printed.find((l) => /^\s*total\s/.test(l))).toContain(table.total.costText);
}, 30_000);

test("a record whose last line is incomplete opens with a notice", async () => {
  fake.script({ chunks: ["One."], usage: { input: 1000, output: 200 } });
  const id = await session(SONNET, "alpha\n");
  appendFileSync(fileOf(id), '{"seq":99,"time":"2026-12-08T00:00:00.000Z","type":"assist');

  core = await serve(box);
  const body = await core.json(`/api/sessions/${id}`);
  expect(body.notice).toContain("last line");
  expect(body.notice).toContain("incomplete");
  expect(body.exchange.map((i: any) => i.kind)).toContain("reply");
  const table = await core.json(`/api/sessions/${id}/cost`);
  expect(table.total.costText).toBe("$0.006000 (anthropic, USD)");
  expect(table.notes.join(" ")).toContain("unreadable line");
}, 30_000);

test("a damaged record is an error naming the damaged line, with no exchange", async () => {
  fake.script({ chunks: ["One."], usage: { input: 1000, output: 200 } }, { chunks: ["Two."], usage: { input: 1000, output: 200 } });
  const id = await session(SONNET, "alpha\nbeta\n");
  const lines = readFileSync(fileOf(id), "utf8").split("\n");
  lines[2] = lines[2]!.slice(0, 10);
  box.skipRebuildCheck("the record is damaged on purpose");
  writeFileSync(fileOf(id), lines.join("\n"));

  core = await serve(box);
  for (const path of [`/api/sessions/${id}`, `/api/sessions/${id}/cost`]) {
    const response = await core.api(path);
    expect(response.status).toBe(422);
    const body = (await response.json()) as any;
    expect(body.line).toBe(3);
    expect(body.error).toContain("damaged at line 3");
    expect(body.exchange).toBeUndefined();
    expect(body.turns).toBeUndefined();
  }
  // It is still listed, so it can be found.
  expect((await core.json("/api/sessions")).sessions.map((s: any) => s.id)).toEqual([id]);
}, 30_000);

test("interrupts and warnings in a record are in the exchange", async () => {
  const dir = join(box.home, "sessions");
  mkdirSync(dir, { recursive: true });
  const id = "20261208-120000-abcdef";
  const events = [
    { type: "session_start", sessionId: id, cwd: "C:\\work", provider: "anthropic", model: "claude-sonnet-4-5" },
    { type: "user_message", message: { role: "user", content: "a bare string prompt, as older records have" } },
    { type: "interrupt", turn: 1, during: "reply" },
    { type: "assistant_message", message: { role: "assistant", content: [{ type: "text", text: "Par" }], stopReason: "aborted" } },
    { type: "warning", kind: "turn_cost", turn: 1, text: "warning: turn 1 cost a lot" },
  ].map((e, seq) => JSON.stringify({ seq, time: "2026-12-08T12:00:00.000Z", ...e }));
  writeFileSync(join(dir, `${id}.jsonl`), events.join("\n") + "\n");

  core = await serve(box);
  const body = await core.json(`/api/sessions/${id}`);
  expect(body.session.status).toBe("interrupted");
  expect(body.exchange).toMatchObject([
    { kind: "user", text: "a bare string prompt, as older records have" },
    { kind: "interrupt", turn: 1, during: "reply" },
    { kind: "reply", text: "Par", stopReason: "aborted" },
    { kind: "warning", warning: "turn_cost", text: "warning: turn 1 cost a lot" },
  ]);
});

test("an unknown session is 404, and a session id cannot name a file outside the sessions folder", async () => {
  mkdirSync(join(box.home, "sessions"), { recursive: true });
  writeFileSync(join(box.home, "secret.jsonl"), "{}\n");
  core = await serve(box);
  expect((await core.api("/api/sessions/20000101-000000-nosuch")).status).toBe(404);
  expect((await core.api("/api/sessions/..%2Fsecret")).status).toBe(404);
  expect((await core.api("/api/sessions/..%5Csecret/cost")).status).toBe(404);
});

test("a session's title is the first non-blank line of the developer's first message, as typed, cut short", () => {
  const user = (fields: Record<string, unknown>) => ({ type: "user_message", seq: 1, time: "", ...fields }) as any;
  const message = (content: unknown) => ({ role: "user", content });
  expect(titleOf([])).toBeUndefined();
  // An extension's message and a recall note are passed over.
  expect(titleOf([user({ by: "memory", message: message("recall") }), user({ by: "ext", message: message("x") }), user({ message: message("\n  fix the build  \nthen test") })])).toBe("fix the build");
  // Content as parts; a skill's expansion gives way to what was typed.
  expect(titleOf([user({ message: message([{ type: "text", text: "look at" }, { type: "text", text: " this" }]) })])).toBe("look at this");
  expect(titleOf([user({ typed: "/review", message: message("A long expanded skill prompt") })])).toBe("/review");
  // A Handoff's headings give way to its first line of text.
  expect(titleOf([user({ message: message("## Goal\n\nRename it.\n\n## Next\nTest.") })])).toBe("Rename it.");
  expect(titleOf([user({ message: message("# Only a heading") })])).toBe("Only a heading");
  const long = titleOf([user({ message: message("word ".repeat(40)) })])!;
  expect(long.length).toBeLessThanOrEqual(80);
  expect(long.endsWith("…")).toBe(true);
});

test("a session is listed with its latest message only when it says more than the title", () => {
  const events = (...texts: string[]) => texts.map((typed, seq) => ({ type: "user_message", typed, seq, time: `2026-01-0${seq + 1}T00:00:00.000Z` })) as any;
  expect(listEntry(summarise("a.jsonl", events("fix the menu"), 0)).latest).toBeUndefined();
  expect(listEntry(summarise("a.jsonl", events("fix the menu", "now the footer"), 0))).toMatchObject({
    title: "fix the menu", latest: "now the footer", askedAt: "2026-01-02T00:00:00.000Z",
  });
});

test("a session is listed with when its latest turn was recorded", () => {
  const events = [{ type: "user_message", typed: "fix the menu", time: "2026-01-01T00:00:00.000Z" }, { type: "turn_usage", time: "2026-01-01T02:00:00.000Z", tokens: {}, cost: null }] as any;
  expect(listEntry(summarise("a.jsonl", events, 0)).workedAt).toBe("2026-01-01T02:00:00.000Z");
});
