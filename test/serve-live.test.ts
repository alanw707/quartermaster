import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Live sessions through `qm serve` (ticket 04): starting a session, its event
 * stream, sending messages and ending it, driven over HTTP as the app drives
 * it, against the fake provider.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 in prices/anthropic.json: $3 input, $15 output per million tokens; 200,000-token limit.
const SONNET = { provider: "anthropic", model: "claude-sonnet-4-5" };

let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const startCore = async () => (core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" }));

const post = (path: string, body: unknown) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Start a session and return what the core answered. */
async function start(fields: Record<string, unknown> = {}): Promise<{ id: string; record: string }> {
  const response = await post("/api/sessions", { ...SONNET, cwd: box.work, permissionLevel: "ask", ...fields });
  const body: any = await response.json();
  if (response.status !== 201) throw new Error(`start: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

/** An open event stream: the events read so far, and a way to wait for one. */
async function stream(id: string) {
  const response = await core!.api(`/api/sessions/${id}/events`);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/x-ndjson");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: any[] = [];
  let closed = false;
  let buffered = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) {
        closed = true;
        return;
      }
      buffered += decoder.decode(value, { stream: true });
      for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
        events.push(JSON.parse(buffered.slice(0, i)));
        buffered = buffered.slice(i + 1);
      }
    }
  })();
  return {
    events,
    closed: () => closed,
    /** Wait for an event that fits, and return it. */
    async until(fits: (event: any) => boolean, ms = 10_000): Promise<any> {
      for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(10)) {
        const found = events.find(fits);
        if (found) return found;
      }
      throw new Error(`no such event; got ${JSON.stringify(events)}`);
    },
    cancel: () => reader.cancel(),
  };
}

const turnEnded = (turn: number) => (e: any) => e.type === "turn_ended" && e.turn === turn;
const recordOf = (id: string) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));

test("a session started from the app streams its reply as text deltas, then the turn's usage and the end of the turn", async () => {
  fake.script({ chunks: ["Hello ", "there."], usage: { input: 1000, output: 200 } });
  await startCore();

  const { id, record } = await start();
  expect(record).toBe(join(box.home, "sessions", `${id}.jsonl`));
  expect(existsSync(record)).toBe(true);
  const events = await stream(id);
  const sent = await post(`/api/sessions/${id}/messages`, { text: "say hello" });
  expect(sent.status).toBe(202);

  await events.until(turnEnded(1));
  // The stream opens with the session as it stands, then carries the runner's events.
  expect(events.events[0]).toMatchObject({ type: "stream_opened", session: { id, provider: "anthropic", model: "claude-sonnet-4-5", busy: false } });
  expect(events.events.filter((e) => e.type === "text_delta").map((e) => e.text)).toEqual(["Hello ", "there."]);
  expect(events.events.map((e) => e.type).filter((t) => t !== "text_delta")).toEqual(["stream_opened", "turn_usage", "turn_ended"]);
  const usage = events.events.find((e) => e.type === "turn_usage");
  expect(usage.usage).toMatchObject({ turn: 1, tokens: { input: 1000, output: 200 }, cost: { provider: "anthropic", unit: "USD" } });
  expect(usage.usage.context).toMatchObject({ limit: 200_000 });
  expect(usage.total).toMatchObject({ turns: 1 });
  // With the lines `qm run` prints after a turn: (1000*3 + 200*15) / 1e6.
  expect(usage.text).toContain("turn 1 tokens: 1,000 input, 200 output, 0 cached-read, 0 cache-write\n");
  expect(usage.text).toContain("turn 1 cost: $0.006000 (anthropic, USD)\nsession cost: $0.006000 (anthropic, USD) over 1 turn\n");
  expect(events.events.at(-1)).toEqual({ type: "turn_ended", turn: 1, ok: true, interrupted: false });

  // The record is the session's own, with the folder and level chosen.
  const start_ = recordOf(id)[0];
  expect(start_).toMatchObject({ type: "session_start", sessionId: id, cwd: box.work, provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask" });
}, 30_000);

test("a tool call at allow-edits writes the file, with the call and the level's decision as events", async () => {
  fake.script(
    { chunks: ["Making it."], toolUse: { id: "toolu_w1", name: "write", input: { path: "new.txt", content: "fresh\n" } }, usage: { input: 1000, output: 200 } },
    { chunks: ["Written."], usage: { input: 1300, output: 20 } },
  );
  await startCore();
  const { id } = await start({ permissionLevel: "allow-edits" });
  const events = await stream(id);

  await post(`/api/sessions/${id}/messages`, { text: "make the file" });
  await events.until(turnEnded(1));

  expect(readFileSync(join(box.work, "new.txt"), "utf8")).toBe("fresh\n");
  const shown = events.events.filter((e) => ["tool_call", "permission_asked", "permission_decided"].includes(e.type));
  expect(shown).toEqual([
    { type: "tool_call", toolCallId: "toolu_w1", name: "write", arguments: { path: "new.txt", content: "fresh\n" } },
    { type: "permission_decided", toolCallId: "toolu_w1", name: "write", decision: "allowed", by: "level" },
  ]);
  expect(events.events.filter((e) => e.type === "text_delta").map((e) => e.text).join("")).toBe("Making it.Written.");
}, 30_000);

test("a call that would ask is denied, as no one can be asked yet, and the model is told", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_s1", name: "shell", input: { command: "echo hi" } } },
    { chunks: ["Understood."] },
  );
  await startCore();
  const { id } = await start({ permissionLevel: "allow-edits" });
  const events = await stream(id);

  await post(`/api/sessions/${id}/messages`, { text: "run it" });
  await events.until(turnEnded(1));

  expect(events.events.find((e) => e.type === "permission_decided")).toEqual({
    type: "permission_decided", toolCallId: "toolu_s1", name: "shell", decision: "denied", by: "end_of_input",
  });
  const result = recordOf(id).find((e) => e.type === "tool_result");
  expect(JSON.stringify(result.message.content)).toContain("denied");
}, 30_000);

test("a turn that costs more than the threshold is warned about, as an event after its usage", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ warnings: { turnCost: { USD: 0.01 } } }));
  // (4000*3 + 200*15) / 1,000,000 = 0.015: over the threshold.
  fake.script({ chunks: ["Dear."], usage: { input: 4000, output: 200 } });
  await startCore();
  const { id } = await start();
  const events = await stream(id);

  await post(`/api/sessions/${id}/messages`, { text: "go" });
  await events.until(turnEnded(1));

  const types = events.events.map((e) => e.type).filter((t) => t !== "text_delta");
  expect(types).toEqual(["stream_opened", "turn_usage", "warning", "turn_ended"]);
  const warning = events.events.find((e) => e.type === "warning").warning;
  expect(warning).toMatchObject({ kind: "turn_cost", turn: 1, threshold: 0.01 });
  expect(warning.text).toBe("warning: turn 1 cost $0.015000 (anthropic, USD), over the per-turn threshold of $0.01");
}, 30_000);

test("a provider error ends the turn with the failure line the command line prints", async () => {
  fake.script({ chunks: [], status: 400, errorType: "invalid_request_error", errorMessage: "prompt is too long" });
  await startCore();
  const { id } = await start();
  const events = await stream(id);

  await post(`/api/sessions/${id}/messages`, { text: "go" });
  const ended = await events.until(turnEnded(1));

  expect(ended).toMatchObject({ ok: false, interrupted: false });
  const failure = events.events.find((e) => e.type === "failure");
  expect(failure.text).toStartWith("qm: the provider request failed");
  expect(failure.text).toContain("prompt is too long");
}, 30_000);

test("a message is refused while a turn runs, and taken once it has ended", async () => {
  fake.script({ chunks: ["Slow ", "reply."], holdLast: true }, { chunks: ["Next."] });
  await startCore();
  const { id } = await start();
  const events = await stream(id);

  expect((await post(`/api/sessions/${id}/messages`, { text: "first" })).status).toBe(202);
  await events.until((e) => e.type === "text_delta");
  const refused = await post(`/api/sessions/${id}/messages`, { text: "too soon" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as any).error).toContain("a turn is running");

  fake.release();
  await events.until(turnEnded(1));
  expect((await post(`/api/sessions/${id}/messages`, { text: "second" })).status).toBe(202);
  await events.until(turnEnded(2));
  expect(recordOf(id).filter((e) => e.type === "user_message")).toHaveLength(2);
}, 30_000);

test("a message with no text is refused", async () => {
  await startCore();
  const { id } = await start();
  expect((await post(`/api/sessions/${id}/messages`, { text: "  " })).status).toBe(400);
});

test("ending a session records user_exit, tells the stream and closes it", async () => {
  fake.script({ chunks: ["Hi."] });
  await startCore();
  const { id } = await start();
  const events = await stream(id);
  await post(`/api/sessions/${id}/messages`, { text: "hi" });
  await events.until(turnEnded(1));

  const ended = await post(`/api/sessions/${id}/end`, {});
  expect(ended.status).toBe(200);
  expect(await ended.json()).toEqual({ id, reason: "user_exit" });

  await events.until((e) => e.type === "session_ended");
  expect(events.events.at(-1)).toEqual({ type: "session_ended", reason: "user_exit" });
  for (let i = 0; i < 100 && !events.closed(); i++) await Bun.sleep(10);
  expect(events.closed()).toBe(true);
  expect(recordOf(id).at(-1)).toMatchObject({ type: "session_end", reason: "user_exit" });

  // It is no longer running: no stream, no messages, but it is a past session now.
  expect((await core!.api(`/api/sessions/${id}/events`)).status).toBe(404);
  expect((await post(`/api/sessions/${id}/messages`, { text: "more" })).status).toBe(404);
  const past = await core!.json(`/api/sessions/${id}`);
  expect(past.session).toMatchObject({ status: "ended", endReason: "user_exit" });
}, 30_000);

test("two sessions on the same provider run at once, and each record verifies and holds only its own requests", async () => {
  fake.script(
    { chunks: ["Alpha ", "reply."], holdLast: true, usage: { input: 100, output: 10 } },
    { chunks: ["Beta reply."], usage: { input: 200, output: 20 } },
  );
  await startCore();
  const a = await start();
  const b = await start();
  expect(b.id).not.toBe(a.id);
  const streamA = await stream(a.id);
  const streamB = await stream(b.id);

  await post(`/api/sessions/${a.id}/messages`, { text: "question alpha" });
  await streamA.until((e) => e.type === "text_delta");
  // B's whole turn runs while A's reply is still streaming.
  await post(`/api/sessions/${b.id}/messages`, { text: "question beta" });
  await streamB.until(turnEnded(1));
  fake.release();
  await streamA.until(turnEnded(1));

  expect(streamA.events.filter((e) => e.type === "text_delta").map((e) => e.text).join("")).toBe("Alpha reply.");
  expect(streamB.events.filter((e) => e.type === "text_delta").map((e) => e.text).join("")).toBe("Beta reply.");
  expect(streamA.events.find((e) => e.type === "turn_usage").usage.tokens).toMatchObject({ input: 100, output: 10 });
  expect(streamB.events.find((e) => e.type === "turn_usage").usage.tokens).toMatchObject({ input: 200, output: 20 });

  for (const [mine, theirs] of [[a, "question beta"], [b, "question alpha"]] as const) {
    expect(recordOf(mine.id).filter((e) => e.type === "request")).toHaveLength(1);
    const printed = await box.run(["request", mine.id, "1"]);
    expect(printed.code).toBe(0);
    expect(printed.stderr).toContain("Verified: request 1 of 1");
    expect(printed.stdout).not.toContain(theirs);
  }
  expect((await box.run(["request", a.id, "1"])).stdout).toContain("question alpha");
  expect((await box.run(["request", b.id, "1"])).stdout).toContain("question beta");
}, 30_000);

test("when stdin closes, qm serve ends each running session as app_closed, a running turn first interrupted", async () => {
  fake.script({ chunks: ["Done."] }, { chunks: ["Never ", "finished."], holdLast: true });
  await startCore();
  const idle = await start();
  const busy = await start();
  const idleStream = await stream(idle.id);
  await post(`/api/sessions/${idle.id}/messages`, { text: "hi" });
  await idleStream.until(turnEnded(1));
  const busyStream = await stream(busy.id);
  await post(`/api/sessions/${busy.id}/messages`, { text: "go on" });
  await busyStream.until((e) => e.type === "text_delta");

  expect(await core!.stop()).toBe(0);
  core = undefined;

  expect(recordOf(idle.id).at(-1)).toMatchObject({ type: "session_end", reason: "app_closed" });
  const busyRecord = recordOf(busy.id);
  expect(busyRecord.at(-1)).toMatchObject({ type: "session_end", reason: "app_closed" });
  expect(busyRecord.find((e) => e.type === "interrupt")).toMatchObject({ turn: 1, during: "reply" });
  expect(idleStream.events.at(-1)).toEqual({ type: "session_ended", reason: "app_closed" });
  expect(busyStream.events.at(-1)).toEqual({ type: "session_ended", reason: "app_closed" });
}, 30_000);

test("running sessions are in the session list as running, and open with their conversation so far", async () => {
  fake.script({ chunks: ["Hi there."], usage: { input: 1000, output: 200 } });
  await startCore();
  const { id } = await start();
  const events = await stream(id);
  await post(`/api/sessions/${id}/messages`, { text: "hello" });
  await events.until(turnEnded(1));

  const list = await core!.json("/api/sessions");
  expect(list.sessions.find((s: any) => s.id === id)).toMatchObject({ id, status: "running", turns: 1, costText: "$0.006000 (anthropic, USD)" });
  const one = await core!.json(`/api/sessions/${id}`);
  expect(one.session.status).toBe("running");
  expect(one.conversation.map((i: any) => i.kind)).toEqual(["user", "reply", "turn_usage"]);
}, 30_000);

test("a session cannot start in a folder that does not exist, or with an unknown provider or level", async () => {
  await startCore();
  const missing = await post("/api/sessions", { ...SONNET, cwd: join(box.work, "nowhere"), permissionLevel: "ask" });
  expect(missing.status).toBe(400);
  expect(((await missing.json()) as any).error).toContain("does not exist");
  expect((await post("/api/sessions", { provider: "nobody", model: "m", cwd: box.work, permissionLevel: "ask" })).status).toBe(400);
  expect((await post("/api/sessions", { ...SONNET, cwd: box.work, permissionLevel: "anything-goes" })).status).toBe(400);
  expect(box.recordFiles()).toEqual([]);
});

test("a session cannot start on a provider with no login, and the error names the login command", async () => {
  await startCore();
  const response = await post("/api/sessions", { provider: "copilot", model: "gpt-4o", cwd: box.work, permissionLevel: "ask" });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "not logged in to Copilot. Run: qm login copilot", login: "qm login copilot" });
  expect(box.recordFiles()).toEqual([]);
});

test("no endpoint changes a running session's model (ADR-0008)", async () => {
  fake.script({ chunks: ["Same model."] });
  await startCore();
  const { id } = await start();

  const switched = await post(`/api/sessions/${id}/messages`, { text: "hi", model: "claude-opus-4-1" });
  expect(switched.status).toBe(400);
  expect(((await switched.json()) as any).error).toContain("ADR-0008");
  for (const method of ["PUT", "PATCH", "POST"]) {
    const response = await core!.api(`/api/sessions/${id}`, { method, body: JSON.stringify({ model: "claude-opus-4-1" }) });
    expect(response.status).toBe(405);
  }
  const events = await stream(id);
  await post(`/api/sessions/${id}/messages`, { text: "hi" });
  await events.until(turnEnded(1));
  expect(events.events.find((e) => e.type === "turn_usage").usage.model).toBe("claude-sonnet-4-5");
  expect(fake.requests.map((r) => r.json.model)).toEqual(["claude-sonnet-4-5"]);
}, 30_000);
