import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import type { SessionEvent } from "../src/record.ts";
import { rebuildRequest, requestEvents } from "../src/requests.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { killProcessTree } from "../src/tools/shell.ts";

/**
 * Recovering a session qm stopped without ending (a crash, a kill, a power
 * cut): its record has no `session_end`, and the process its running mark
 * names is gone. Continue reopens it: tool calls left without a result get
 * one saying so, recorded like any other, and the session runs on.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let box: Sandbox;
let fake: FakeProvider;
let core: Served | undefined;

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake?.stop();
  box?.cleanup();
});

const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];

async function setUp(): Promise<Record<string, string>> {
  box = sandbox();
  fake = startFakeProvider();
  await box.run(["login", "anthropic"], KEY + "\n");
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ permissionLevel: "yolo" }));
  return { QM_ANTHROPIC_BASE_URL: fake.url };
}

/** Start `qm run`, send one message, wait until the record satisfies `ready`, then kill qm and everything it started. */
async function crashWhen(env: Record<string, string>, ready: (events: SessionEvent[]) => boolean): Promise<string> {
  const child = box.spawn(RUN, env);
  child.stdin.write("go\n");
  child.stdin.flush();
  for (const end = Date.now() + 20_000; !ready(box.records()[0] ?? []); await Bun.sleep(20)) {
    if (Date.now() > end) throw new Error("the session never got that far");
  }
  await killProcessTree(child.pid);
  await child.exited;
  const events = box.records()[0]!;
  expect(ofType(events, "session_end")).toHaveLength(0);
  return String(events[0]!.sessionId);
}

function expectAllVerify(events: SessionEvent[]) {
  for (const request of requestEvents(events)) expect(rebuildRequest(events, Number(request.index))).toMatchObject({ ok: true });
  expect(checkRecord(events)).toEqual([]);
}

test("a session killed in the middle of a tool call is continued: the call gets a result saying it was cut off, and the model is told", async () => {
  const env = await setUp();
  fake.script({ chunks: ["Running it."], toolUse: { id: "toolu_cut", name: "shell", input: { command: "Start-Sleep 60" } } });
  const id = await crashWhen(env, (events) => ofType(events, "tool_call").length === 1);
  expect(existsSync(join(box.home, "sessions", `${id}.running`))).toBe(true);
  expect(ofType(box.records()[0]!, "tool_result")).toHaveLength(0);

  fake.script({ chunks: ["Carrying on."] });
  const continued = await box.run(["run", "--continue", id], "carry on\n", env);
  expect(continued.stderr).not.toContain("has not ended");
  expect(continued.code).toBe(0);
  expect(continued.stdout).toContain("Carrying on.");

  const events = box.records()[0]!;
  // The repair is recorded before the break, as events like any others.
  const [result] = ofType(events, "tool_result");
  expect(result).toMatchObject({ recovered: true, message: { role: "toolResult", toolCallId: "toolu_cut", toolName: "shell", isError: true } });
  expect(result.message.content[0].text).toContain("qm stopped before this call returned");
  const [resumed] = ofType(events, "session_resumed");
  expect(resumed).toMatchObject({ recovered: { unanswered: 1 } });
  expect(result.seq).toBeLessThan(resumed.seq);
  // The cut-off turn gets the usage it never wrote, so the session's totals count its request.
  const [cutOff, next] = ofType(events, "turn_usage");
  expect(cutOff).toMatchObject({ turn: 1, requests: 1, recovered: true });
  expect(cutOff.tokens.input + cutOff.tokens.output).toBeGreaterThan(0);
  expect(result.seq).toBeLessThan(cutOff.seq);
  expect(cutOff.seq).toBeLessThan(resumed.seq);
  expect(next).toMatchObject({ turn: 2 });
  expect(next.recovered).toBeUndefined();
  // The model sees the call answered, then the new message.
  const sent = JSON.stringify(fake.requests.at(-1)!.json.messages);
  expect(sent).toContain("qm stopped before this call returned");
  expect(sent).toContain("carry on");
  expect(ofType(events, "session_end")).toMatchObject([{ reason: "user_exit" }]);
  expect(existsSync(join(box.home, "sessions", `${id}.running`))).toBe(false);
  expectAllVerify(events);
}, 60_000);

test("a session killed between turns is continued with nothing to repair", async () => {
  const env = await setUp();
  fake.script({ chunks: ["One."] });
  const id = await crashWhen(env, (events) => ofType(events, "turn_usage").length === 1);

  fake.script({ chunks: ["Two."] });
  const continued = await box.run(["run", "--continue", id], "two\n", env);
  expect(continued.code).toBe(0);
  const events = box.records()[0]!;
  expect(ofType(events, "session_resumed")).toMatchObject([{ recovered: { unanswered: 0 } }]);
  expect(ofType(events, "tool_result")).toHaveLength(0);
  // No turn was cut off, so none is metered again.
  expect(ofType(events, "turn_usage").map((usage) => [usage.turn, usage.recovered])).toEqual([[1, undefined], [2, undefined]]);
  expectAllVerify(events);
}, 60_000);

/** Rewrites the crashed session's recorded reply, to stand for a record a real run leaves but the fake provider cannot script. */
function alterReply(id: string, alter: (message: any) => void) {
  const path = join(box.home, "sessions", `${id}.jsonl`);
  const lines = readFileSync(path, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  alter(lines.find((event) => event.type === "assistant_message").message);
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
}

test("a call in a reply whose turn ended is not given a result: nothing of an ended turn was cut off", async () => {
  const env = await setUp();
  fake.script({ chunks: ["One."] });
  const id = await crashWhen(env, (events) => ofType(events, "turn_usage").length === 1);
  alterReply(id, (message) => message.content.push({ type: "toolCall", id: "toolu_old", name: "shell", arguments: {} }));

  fake.script({ chunks: ["Two."] });
  const continued = await box.run(["run", "--continue", id], "two\n", env);
  expect(continued.code).toBe(0);
  const events = box.records()[0]!;
  expect(ofType(events, "tool_result")).toHaveLength(0);
  expect(ofType(events, "session_resumed")).toMatchObject([{ recovered: { unanswered: 0 } }]);
  // And no turn is counted twice.
  expect(ofType(events, "turn_usage").map((usage) => [usage.turn, usage.recovered])).toEqual([[1, undefined], [2, undefined]]);
}, 60_000);

test("a call in a reply that was interrupted is not given a result: that reply is never sent again, so the result would answer nothing", async () => {
  const env = await setUp();
  fake.script({ chunks: ["Running it."], toolUse: { id: "toolu_cut", name: "shell", input: { command: "Start-Sleep 60" } } });
  const id = await crashWhen(env, (events) => ofType(events, "tool_call").length === 1);
  // The turn never ended (no usage), but its reply is recorded as cut off mid-stream.
  alterReply(id, (message) => void (message.stopReason = "aborted"));

  fake.script({ chunks: ["Carrying on."] });
  const continued = await box.run(["run", "--continue", id], "carry on\n", env);
  expect(continued.code).toBe(0);
  const events = box.records()[0]!;
  expect(ofType(events, "tool_result")).toHaveLength(0);
  expect(ofType(events, "session_resumed")).toMatchObject([{ recovered: { unanswered: 0 } }]);
  // The cut-off turn is still metered, once.
  expect(ofType(events, "turn_usage").map((usage) => [usage.turn, usage.recovered])).toEqual([[1, true], [2, undefined]]);
  const sent = JSON.stringify(fake.requests.at(-1)!.json.messages);
  expect(sent).not.toContain("tool_result");
  expect(sent).not.toContain("toolu_cut");
}, 60_000);

test("the app lists a killed session as interrupted and continues it; one another qm still runs is refused", async () => {
  const env = await setUp();
  fake.script({ chunks: ["One."] });
  const id = await crashWhen(env, (events) => ofType(events, "turn_usage").length === 1);
  core = await serve(box, env);
  const list = (await (await core.api("/api/sessions")).json()) as { sessions: { id: string; status: string; recoverable?: boolean }[] };
  expect(list.sessions.find((s) => s.id === id)).toMatchObject({ status: "interrupted", recoverable: true });
  const response = await core.api(`/api/sessions/${id}/continue`, { method: "POST" });
  expect(response.status).toBe(201);

  // A second session, still running in another qm: listed as interrupted too (its record has no end), but held.
  fake.script({ chunks: ["Held."] });
  const other = box.spawn(RUN, env);
  other.stdin.write("go\n");
  other.stdin.flush();
  const held = () => box.records().find((events) => events[0]!.sessionId !== id);
  for (const end = Date.now() + 20_000; ofType(held() ?? [], "turn_usage").length === 0; await Bun.sleep(20)) {
    if (Date.now() > end) { other.kill(); throw new Error("the second session never finished its turn: " + (await new Response(other.stderr).text()) + JSON.stringify(box.records().map((r) => r.map((e) => e.type)))); }
  }
  const heldId = String(held()![0]!.sessionId);
  const again = (await (await core.api("/api/sessions")).json()) as { sessions: { id: string; status: string; recoverable?: boolean }[] };
  expect(again.sessions.find((s) => s.id === heldId)?.recoverable).toBeUndefined();
  const refused = await core.api(`/api/sessions/${heldId}/continue`, { method: "POST" });
  expect(refused.status).toBe(409);
  other.stdin.end();
  expect(await other.exited).toBe(0);
}, 60_000);

test("in the app, a killed session says it can be continued, and Continue reopens it to take the next message", async () => {
  const { chromium } = await import("playwright-core");
  const env = await setUp();
  fake.script({ chunks: ["Running it."], toolUse: { id: "toolu_cut", name: "shell", input: { command: "Start-Sleep 60" } } });
  const id = await crashWhen(env, (events) => ofType(events, "tool_call").length === 1);
  core = await serve(box, env);
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage();
    await page.goto(core.open);
    const item = page.locator(`#sidebar [data-session="${id}"]`);
    await item.getByText("interrupted, can be continued").waitFor();
    await item.getByRole("link").click();
    await page.getByText("Quartermaster stopped without ending it").waitFor();
    await page.getByRole("button", { name: "Continue this session", exact: true }).click();

    // Reopened live: the cut-off call shows its result, the break says why, and the next message goes through.
    await page.getByLabel("Message").waitFor();
    const live = page.locator("#live");
    await live.getByRole("separator", { name: "recovered: qm had stopped without ending the session" }).waitFor();
    fake.script({ chunks: ["Back at it."] });
    await page.getByLabel("Message").fill("carry on");
    await page.getByLabel("Message").press("Enter");
    await live.getByText("Back at it.").waitFor();
    expect(JSON.stringify(fake.requests.at(-1)!.json.messages)).toContain("qm stopped before this call returned");
  } finally {
    await browser.close();
  }
}, 90_000);
