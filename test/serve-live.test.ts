import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { screenshot } from "./chat-image-fixture.ts";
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
  expect(events.events.map((e) => e.type).filter((t) => t !== "text_delta")).toEqual(["stream_opened", "turn_started", "usage_progress", "turn_usage", "turn_ended"]);
  const usage = events.events.find((e) => e.type === "turn_usage");
  expect(usage.usage).toMatchObject({ turn: 1, tokens: { input: 1000, output: 200 }, cost: { provider: "anthropic", unit: "USD" } });
  expect(usage.usage.context).toMatchObject({ limit: 200_000 });
  expect(usage.total).toMatchObject({ turns: 1 });
  // With the lines `qm run` prints after a turn: (1000*3 + 200*15) / 1e6.
  expect(usage.text).toContain("turn 1 tokens: 1,000 input, 200 output, 0 cached-read, 0 cache-write\n");
  expect(usage.text).toContain("turn 1 cost: $0.006000 (anthropic, USD)\nsession cost: $0.006000 (anthropic, USD) over 1 turn\n");
  expect(events.events.at(-1)).toEqual({ type: "turn_ended", turn: 1, ok: true, interrupted: false, cli: { out: "", err: "" } });
  // Each event carries what `qm run` prints for it.
  expect(usage.cli).toEqual({ out: "\n", err: usage.text });
  expect(events.events.find((e) => e.type === "text_delta").cli).toEqual({ out: "Hello ", err: "" });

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
    {
      type: "tool_call", toolCallId: "toolu_w1", name: "write", arguments: { path: "new.txt", content: "fresh\n" },
      // new.txt did not exist (ticket 09).
      previous: null,
      cli: { out: '\n[write] {"path":"new.txt","content":"fresh\\n"}\n', err: "" },
    },
    { type: "permission_decided", toolCallId: "toolu_w1", name: "write", decision: "allowed", by: "level", how: "level", cli: { out: "", err: "" } },
  ]);
  expect(events.events.filter((e) => e.type === "text_delta").map((e) => e.text).join("")).toBe("Making it.Written.");
}, 30_000);

test("a command denied from the app does not run, and the model is told it was denied", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_s1", name: "shell", input: { command: "Set-Content -Path ran.txt -Value yes" } } },
    { chunks: ["Understood."] },
  );
  await startCore();
  const { id } = await start({ permissionLevel: "allow-edits" });
  const events = await stream(id);

  await post(`/api/sessions/${id}/messages`, { text: "run it" });
  const asked = await events.until((e) => e.type === "permission_asked");
  expect(asked.description).toBe("Permission needed to run a command:\n  | Set-Content -Path ran.txt -Value yes");
  expect((await post(`/api/sessions/${id}/permissions/toolu_s1`, { answer: "maybe" })).status).toBe(400);
  expect((await post(`/api/sessions/${id}/permissions/toolu_s1`, { answer: "deny" })).status).toBe(200);
  await events.until(turnEnded(1));

  expect(existsSync(join(box.work, "ran.txt"))).toBe(false);
  expect(events.events.find((e) => e.type === "permission_decided")).toEqual({
    type: "permission_decided", toolCallId: "toolu_s1", name: "shell", decision: "denied", by: "user", how: "asked", cli: { out: "", err: "" },
  });
  expect(recordOf(id).find((e) => e.type === "permission")).toMatchObject({ toolCallId: "toolu_s1", decision: "denied", by: "user" });
  const result = recordOf(id).find((e) => e.type === "tool_result");
  expect(result.message.content[0].text).toBe(
    "The shell call was denied by user. It did not run and nothing was changed. Do not repeat it unchanged; try another way or ask the user what they want.",
  );
  // The denial went back to the model in the next request.
  expect(fake.requests).toHaveLength(2);
  expect(new TextDecoder().decode(fake.requests[1]!.bytes)).toContain("denied by user");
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
  expect(types).toEqual(["stream_opened", "turn_started", "usage_progress", "turn_usage", "warning", "turn_ended"]);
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

test("a stream opened during a reply gets the text streamed so far, and the rest as deltas; once recorded, the reply is in the exchange only", async () => {
  fake.script({ chunks: ["Slow ", "reply."], holdLast: true });
  await startCore();
  const { id } = await start();
  const first = await stream(id);
  expect((await post(`/api/sessions/${id}/messages`, { text: "first" })).status).toBe(202);
  await first.until((e) => e.type === "text_delta");

  // A page opened mid-reply: the text so far is not in the record yet, so it comes as `replying`.
  const late = await stream(id);
  const opened = await late.until((e) => e.type === "stream_opened");
  expect(opened.replying).toBe("Slow ");
  expect(opened.exchange.filter((item: any) => item.kind === "reply")).toEqual([]);

  fake.release();
  await late.until(turnEnded(1));
  const deltas = late.events.filter((e) => e.type === "text_delta").map((e) => e.text).join("");
  expect(opened.replying + deltas).toBe("Slow reply.");

  // After the turn: the reply is recorded, and nothing is streaming.
  const after = await (await stream(id)).until((e) => e.type === "stream_opened");
  expect(after.replying).toBe("");
  expect(JSON.stringify(after.exchange)).toContain("Slow reply.");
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

test("running sessions are in the session list as running, and open with their exchange so far", async () => {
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
  expect(one.exchange.map((i: any) => i.kind)).toEqual(["user", "reply", "turn_usage"]);
}, 30_000);

test("every per-session view of a running session says it is running, as the session list does", async () => {
  fake.script({ chunks: ["Hi there."], usage: { input: 1000, output: 200 } });
  await startCore();
  const { id } = await start();
  const events = await stream(id);
  await post(`/api/sessions/${id}/messages`, { text: "hello" });
  await events.until(turnEnded(1));

  const context = await core!.json(`/api/sessions/${id}/context`);
  expect(context.session).toMatchObject({ id, status: "running" });
  const repriced = await core!.json(`/api/sessions/${id}/reprice?provider=anthropic&model=claude-sonnet-4-5`);
  expect(repriced.session).toMatchObject({ id, status: "running" });
  const cost = await core!.json(`/api/sessions/${id}/cost`);
  expect(cost.session).toMatchObject({ id, status: "running" });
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

test("a message cannot change the model, nor can the session's own address: only POST .../model does (ADR-0018)", async () => {
  fake.script({ chunks: ["Same model."] });
  await startCore();
  const { id } = await start();

  const switched = await post(`/api/sessions/${id}/messages`, { text: "hi", model: "claude-opus-4-1" });
  expect(switched.status).toBe(400);
  expect(((await switched.json()) as any).error).toContain(`/api/sessions/${id}/model`);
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

// Ticket 05: permission prompts and interrupts.

const answer = (id: string, toolCallId: string, decision: string) => post(`/api/sessions/${id}/permissions/${toolCallId}`, { answer: decision });
/** A record event without its time and sequence number, to compare its shape with what the command line writes. */
const timeless = ({ time: _time, seq: _seq, ...rest }: any) => rest;

test("a write asked about is allowed from the app: the prompt carries the CLI's description, the file is written, the decision recorded as the CLI records it", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "new.txt", content: "fresh\n" } } },
    { chunks: ["Written."] },
  );
  await startCore();
  const { id } = await start({ permissionLevel: "ask" });
  const events = await stream(id);

  await post(`/api/sessions/${id}/messages`, { text: "make the file" });
  const asked = await events.until((e) => e.type === "permission_asked");
  expect(asked).toEqual({
    type: "permission_asked", toolCallId: "toolu_w1", name: "write", arguments: { path: "new.txt", content: "fresh\n" },
    description: "Permission needed to write new.txt (6 characters):\n  | fresh\n  | ",
    previous: null,
    cli: { out: "Permission needed to write new.txt (6 characters):\n  | fresh\n  | \nAllow? [y]es · [n]o · [a]lways ", err: "" },
  });
  // A prompt waiting is part of the session as it stands, for a page opened after it was asked.
  const reopened = await (await stream(id)).until((e) => e.type === "stream_opened");
  // With what the page needs to show it as a diff (ticket 09).
  expect(reopened.session.permission).toEqual({
    toolCallId: "toolu_w1",
    name: "write",
    description: asked.description,
    arguments: { path: "new.txt", content: "fresh\n" },
    previous: null,
  });

  const answered = await answer(id, "toolu_w1", "allow");
  expect(answered.status).toBe(200);
  expect(await answered.json()).toEqual({ toolCallId: "toolu_w1", answer: "allow" });
  await events.until(turnEnded(1));

  expect(readFileSync(join(box.work, "new.txt"), "utf8")).toBe("fresh\n");
  expect(events.events.find((e) => e.type === "permission_decided")).toEqual({
    type: "permission_decided", toolCallId: "toolu_w1", name: "write", decision: "allowed", by: "user", how: "asked", cli: { out: "", err: "" },
  });
  expect(timeless(recordOf(id).find((e) => e.type === "permission"))).toEqual({ type: "permission", toolCallId: "toolu_w1", name: "write", decision: "allowed", by: "user", how: "asked" });
  expect(events.events.find((e) => e.type === "tool_result")).toEqual({
    type: "tool_result", toolCallId: "toolu_w1", name: "write", text: "Created new.txt (6 characters).", isError: false, cli: { out: "", err: "" },
  });

  // Answered once: a second answer, or an answer to an id never asked, is refused.
  expect((await answer(id, "toolu_w1", "deny")).status).toBe(409);
  expect((await answer(id, "toolu_nope", "allow")).status).toBe(404);
}, 30_000);

const interrupt = async (id: string) => {
  const response = await post(`/api/sessions/${id}/interrupt`, {});
  expect(response.status).toBe(200);
  return ((await response.json()) as any).outcome;
};

test("an interrupt during a streamed reply stops the turn, recorded before it stops; idle between turns", async () => {
  fake.script({ chunks: ["Partial ", "never sent."], holdLast: true }, { chunks: ["Next."] });
  await startCore();
  const { id } = await start();
  const events = await stream(id);

  expect(await interrupt(id)).toBe("idle");
  await post(`/api/sessions/${id}/messages`, { text: "go" });
  await events.until((e) => e.type === "text_delta");
  expect(await interrupt(id)).toBe("interrupted");
  expect(await events.until(turnEnded(1))).toEqual({ type: "turn_ended", turn: 1, ok: false, interrupted: true, cli: { out: "", err: "" } });
  expect(events.events.find((e) => e.type === "interrupted").cli).toEqual({ out: "", err: "qm: the turn was interrupted.\n" });
  expect(events.events.some((e) => e.type === "interrupted" && e.turn === 1)).toBe(true);

  const record = recordOf(id);
  expect(timeless(record.find((e) => e.type === "interrupt"))).toEqual({ type: "interrupt", turn: 1, during: "reply" });
  // Recorded before the stream was stopped, so before the partial reply.
  expect(record.findIndex((e) => e.type === "interrupt")).toBeLessThan(record.findIndex((e) => e.type === "assistant_message"));
  expect(await interrupt(id)).toBe("idle");

  // The session carries on.
  await post(`/api/sessions/${id}/messages`, { text: "again" });
  await events.until(turnEnded(2));
  expect(events.events.filter((e) => e.type === "text_delta").map((e) => e.text).join("")).toEndWith("Next.");
}, 30_000);

test("an interrupt while a prompt waits denies the call as interrupted, and the prompt can no longer be answered", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "never.txt", content: "no" } } },
    { chunks: ["Next turn."] },
  );
  await startCore();
  const { id } = await start();
  const events = await stream(id);

  await post(`/api/sessions/${id}/messages`, { text: "write a file" });
  await events.until((e) => e.type === "permission_asked");
  expect(await interrupt(id)).toBe("interrupted");
  await events.until(turnEnded(1));

  expect(existsSync(join(box.work, "never.txt"))).toBe(false);
  expect(events.events.find((e) => e.type === "permission_decided")).toMatchObject({ decision: "denied", by: "interrupt", cli: { out: "\n(interrupted: denied)\n", err: "" } });
  const record = recordOf(id);
  expect(timeless(record.find((e) => e.type === "interrupt"))).toEqual({ type: "interrupt", turn: 1, during: "permission", toolCallId: "toolu_w1" });
  expect(timeless(record.find((e) => e.type === "permission"))).toEqual({ type: "permission", toolCallId: "toolu_w1", name: "write", decision: "denied", by: "interrupt", how: "asked" });
  expect((await answer(id, "toolu_w1", "allow")).status).toBe(409);
  expect(fake.requests).toHaveLength(1);
}, 30_000);

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("an interrupt during a long shell command kills it and the processes it started", async () => {
  // The command starts a grandchild process and waits on it, so killing only the shell would leave it running.
  const command =
    "$p = Start-Process -FilePath ping -ArgumentList '-n','120','127.0.0.1' -PassThru -WindowStyle Hidden; " +
    "Set-Content -Path child.pid -Value $p.Id; $p.WaitForExit()";
  fake.script(
    { chunks: [], toolUse: { id: "toolu_s1", name: "shell", input: { command } } },
    { chunks: ["After the interruption."] },
  );
  await startCore();
  const { id } = await start();
  const events = await stream(id);

  await post(`/api/sessions/${id}/messages`, { text: "run something long" });
  await events.until((e) => e.type === "permission_asked");
  await answer(id, "toolu_s1", "allow");
  const pidFile = join(box.work, "child.pid");
  for (const deadline = Date.now() + 20_000; !existsSync(pidFile) || !readFileSync(pidFile, "utf8").trim(); await Bun.sleep(50)) {
    if (Date.now() > deadline) throw new Error(`the command never started: ${JSON.stringify(events.events)}`);
  }
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  expect(isRunning(pid)).toBe(true);

  expect(await interrupt(id)).toBe("interrupted");
  await events.until(turnEnded(1));
  expect(isRunning(pid)).toBe(false);

  const record = recordOf(id);
  expect(timeless(record.find((e) => e.type === "interrupt"))).toEqual({ type: "interrupt", turn: 1, during: "tool", toolCallId: "toolu_s1" });
  const result = record.find((e) => e.type === "tool_result");
  expect(result.message.isError).toBe(true);
  expect(result.message.content[0].text).toContain("interrupted");
  expect(fake.requests).toHaveLength(1);
}, 40_000);

// The security checks of ADR-0010, through the live routes: the event stream and the POST routes
// that act on a session refuse a request with no token, a wrong token, a foreign Origin or a foreign Host.

/** A raw request, so the `Host` header can be anything (fetch sets its own). Resolves with the status. */
function raw(url: string, method: string, headers: Record<string, string>, body?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("the event stream, sending a message and answering a permission prompt refuse no token, a wrong token, a foreign Origin and a foreign Host", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "new.txt", content: "fresh\n" } } },
    { chunks: ["Written."] },
  );
  await startCore();
  const { id } = await start({ permissionLevel: "ask" });
  const events = await stream(id);
  await post(`/api/sessions/${id}/messages`, { text: "make the file" });
  await events.until((e) => e.type === "permission_asked");
  const requestsBefore = fake.requests.length;

  const port = new URL(core!.address).port;
  const json = { "content-type": "application/json" };
  const auth = { authorization: `Bearer ${core!.token}` };
  const routes = [
    { method: "GET", path: `/api/sessions/${id}/events` },
    { method: "POST", path: `/api/sessions/${id}/messages`, body: JSON.stringify({ text: "sneak in" }) },
    { method: "POST", path: `/api/sessions/${id}/permissions/toolu_w1`, body: JSON.stringify({ answer: "allow" }) },
  ];
  for (const { method, path, body } of routes) {
    const url = core!.address + path;
    expect([path, await raw(url, method, { ...json }, body)]).toEqual([path, 401]);
    expect([path, await raw(url, method, { ...json, authorization: "Bearer not-the-token" }, body)]).toEqual([path, 401]);
    expect([path, await raw(url, method, { ...json, ...auth, origin: "http://evil.example" }, body)]).toEqual([path, 403]);
    expect([path, await raw(url, method, { ...json, ...auth, host: `evil.example:${port}` }, body)]).toEqual([path, 403]);
  }

  // Nothing refused reached the session: the prompt still waits, no message was sent, the file is not written.
  await Bun.sleep(200);
  expect(fake.requests.length).toBe(requestsBefore);
  expect(existsSync(join(box.work, "new.txt"))).toBe(false);
  expect(recordOf(id).some((e) => e.type === "permission")).toBe(false);
  expect((await answer(id, "toolu_w1", "deny")).status).toBe(200);
  await events.until(turnEnded(1));
}, 30_000);

test("the token is never written to a session record", async () => {
  fake.script(
    { chunks: ["Making it."], toolUse: { id: "toolu_w1", name: "write", input: { path: "new.txt", content: "fresh\n" } }, usage: { input: 1000, output: 200 } },
    { chunks: ["Written."], usage: { input: 1300, output: 20 } },
  );
  await startCore();
  const { id, record } = await start({ permissionLevel: "ask" });
  const events = await stream(id);
  await post(`/api/sessions/${id}/messages`, { text: "make the file" });
  await events.until((e) => e.type === "permission_asked");
  expect((await answer(id, "toolu_w1", "allow")).status).toBe(200);
  await events.until(turnEnded(1));
  expect((await post(`/api/sessions/${id}/end`, {})).status).toBe(200);

  const written = readFileSync(record, "utf8");
  expect(written).toContain("session_end");
  expect(written).not.toContain(core!.token);
}, 30_000);

test("a screenshot-only message reaches the provider, the session record and the exchange", async () => {
  fake.script({ chunks: ["I see it."] });
  await startCore();
  const { id } = await start();
  const events = await stream(id);
  const data = screenshot.toString("base64");
  const image = { type: "image", mimeType: "image/png", data };
  const url = `/api/sessions/${id}/messages`;
  expect((await post(url, { image: { ...image, mimeType: "image/jpeg" } })).status).toBe(400);
  expect((await post(url, { image: { ...image, data: "not base64" } })).status).toBe(400);
  expect((await post(url, { image: { ...image, data: data + "A".repeat(7_000_000) } })).status).toBe(400);
  expect(fake.requests).toHaveLength(0);
  expect((await post(url, { image })).status).toBe(202);
  await events.until(turnEnded(1));
  expect(fake.requests[0]!.json.messages.at(-1).content).toEqual([
    expect.objectContaining({ type: "image", source: { type: "base64", media_type: "image/png", data } }),
  ]);
  expect(recordOf(id).find((event) => event.type === "user_message").message.content).toEqual([image]);
  const detail = await (await core!.api(`/api/sessions/${id}`)).json() as any;
  expect(detail.exchange).toContainEqual(expect.objectContaining({ kind: "user", text: "", image }));
  await events.cancel();
}, 30_000);

test("an image on a model without image input is refused before the request", async () => {
  await startCore();
  const { id } = await start({ model: "unlisted-text-only" });
  const response = await post(`/api/sessions/${id}/messages`, {
    text: "What is this?",
    image: { type: "image", mimeType: "image/png", data: screenshot.toString("base64") },
  });
  expect(response.status).toBe(400);
  expect(await response.text()).toContain("does not support image attachments");
  expect(fake.requests).toHaveLength(0);
}, 30_000);
