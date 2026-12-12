/**
 * Switching model from the app (ADR-0018): `POST /api/sessions/:id/model`,
 * its validation, the stream's `model_changed`, the models listing's thinking
 * levels and context windows, and the session list's entry.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRecord } from "../src/rebuild-check.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";

let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const post = (path: string, body: unknown) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function start(): Promise<string> {
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const body: any = await response.json();
  if (response.status !== 201) throw new Error(`start: ${response.status} ${JSON.stringify(body)}`);
  return body.id;
}

/** An open event stream: the events read so far, and a way to wait for one. */
async function stream(id: string) {
  const response = await core!.api(`/api/sessions/${id}/events`);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: any[] = [];
  let buffered = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffered += decoder.decode(value, { stream: true });
      for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
        events.push(JSON.parse(buffered.slice(0, i)));
        buffered = buffered.slice(i + 1);
      }
    }
  })();
  return {
    events,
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

const recordOf = (id: string) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));

test("the models listing gives each model's thinking levels and context windows, from its own data", async () => {
  const listed: any = await core!.json("/api/providers/anthropic/models");
  const byId = (id: string) => listed.models.find((m: any) => m.id === id);
  expect(byId("claude-sonnet-4-6")).toMatchObject({ thinkingLevels: ["off", "minimal", "low", "medium", "high"], contextWindows: [{ tokens: 1_000_000 }] });
  expect(byId("claude-opus-4-7").thinkingLevels).toContain("xhigh");
  expect(byId("claude-3-5-haiku-20241022")).toMatchObject({ thinkingLevels: ["off"], contextWindows: [{ tokens: 200_000 }] });
});

test("a switch is validated: provider, model, thinking level and context window, each with its reason", async () => {
  const id = await start();
  const tryIt = async (body: unknown) => {
    const response = await post(`/api/sessions/${id}/model`, body);
    return { status: response.status, body: (await response.json()) as any };
  };
  expect(await tryIt({ model: "claude-haiku-4-5" })).toMatchObject({ status: 400, body: { error: expect.stringContaining("name a provider") } });
  expect(await tryIt({ provider: "openai", model: "gpt-5" })).toMatchObject({ status: 400, body: { error: expect.stringContaining("name a provider") } });
  expect(await tryIt({ provider: "anthropic" })).toMatchObject({ status: 400, body: { error: "name a model" } });
  expect(await tryIt({ provider: "anthropic", model: "claude-haiku-4-5", thinking: "max" })).toMatchObject({ status: 400, body: { error: expect.stringContaining("name a thinking level") } });
  expect(await tryIt({ provider: "anthropic", model: "claude-haiku-4-5", contextWindow: "200k" })).toMatchObject({ status: 400, body: { error: expect.stringContaining("whole number of tokens") } });
  // What the model does not offer.
  expect(await tryIt({ provider: "anthropic", model: "claude-3-5-haiku-20241022", thinking: "high" })).toMatchObject({
    status: 400,
    body: { error: "claude-3-5-haiku-20241022 takes thinking off, not high" },
  });
  expect(await tryIt({ provider: "anthropic", model: "claude-haiku-4-5", contextWindow: 1_000_000 })).toMatchObject({
    status: 400,
    body: { error: "claude-haiku-4-5 has no context window of 1000000 tokens (it has 200000)" },
  });
  // A provider not logged in names the login.
  expect(await tryIt({ provider: "copilot", model: "gpt-4.1" })).toMatchObject({ status: 409, body: { login: "qm login copilot" } });
  expect((await post(`/api/sessions/nope/model`, { provider: "anthropic", model: "claude-haiku-4-5" })).status).toBe(404);
  // Nothing was recorded for any of them.
  expect(recordOf(id).some((e) => e.type === "model_changed")).toBe(false);
}, 30_000);

test("the Inspector names the switch as the cause of the cache miss on the request after it", async () => {
  fake.script({ chunks: ["Sonnet."], usage: { input: 100, output: 5, cacheRead: 900 } }, { chunks: ["Haiku."], usage: { input: 1100, output: 5, cacheRead: 0 } });
  const id = await start();
  const events = await stream(id);
  await events.until((e) => e.type === "stream_opened");
  expect((await post(`/api/sessions/${id}/messages`, { text: "one" })).status).toBe(202);
  await events.until((e) => e.type === "turn_ended" && e.turn === 1);
  expect((await post(`/api/sessions/${id}/model`, { provider: "anthropic", model: "claude-haiku-4-5" })).status).toBe(200);
  expect((await post(`/api/sessions/${id}/messages`, { text: "two" })).status).toBe(202);
  await events.until((e) => e.type === "turn_ended" && e.turn === 2);
  events.cancel();

  const second: any = await core!.json(`/api/sessions/${id}/requests/2`);
  expect(second.cacheMiss).toBe(true);
  expect(second.cache.cause).toMatchObject({ against: 1, what: "model" });
  expect(second.cache.cause.text).toContain("What changed first against request 1: the model.");
}, 30_000);

test("a switch is refused while a turn runs", async () => {
  fake.script({ chunks: ["Wait", "ing."], holdLast: true });
  const id = await start();
  expect((await post(`/api/sessions/${id}/messages`, { text: "go" })).status).toBe(202);
  for (let i = 0; i < 200 && fake.requests.length === 0; i++) await Bun.sleep(10);
  const refused = await post(`/api/sessions/${id}/model`, { provider: "anthropic", model: "claude-haiku-4-5" });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as any).error).toContain("a turn is running");
  fake.release();
}, 30_000);

test("a switch takes effect from the next message, is told on the stream and in the list, and is recorded", async () => {
  fake.script({ chunks: ["Sonnet."] }, { chunks: ["Haiku."] });
  const id = await start();
  const events = await stream(id);
  await events.until((e) => e.type === "stream_opened");
  expect((await post(`/api/sessions/${id}/messages`, { text: "one" })).status).toBe(202);
  await events.until((e) => e.type === "turn_ended" && e.turn === 1);

  const switched = await post(`/api/sessions/${id}/model`, { provider: "anthropic", model: "claude-haiku-4-5", thinking: "low", contextWindow: 200_000 });
  expect(switched.status).toBe(200);
  expect(((await switched.json()) as any).session).toMatchObject({
    provider: "anthropic",
    model: "claude-haiku-4-5",
    modelChoice: { model: "claude-haiku-4-5", thinking: "low", contextLimit: { tokens: 200_000 }, contextWindows: [{ tokens: 200_000 }] },
  });
  // Told on the stream, with the line the command line prints.
  expect(await events.until((e) => e.type === "model_changed")).toMatchObject({ provider: "anthropic", model: "claude-haiku-4-5", wire: "anthropic-messages", thinking: "low", contextLimit: { tokens: 200_000 } });
  // The list names the new model.
  const listed: any = await core!.json("/api/sessions");
  expect(listed.sessions.find((s: any) => s.id === id)).toMatchObject({ model: "claude-haiku-4-5" });

  expect((await post(`/api/sessions/${id}/messages`, { text: "two" })).status).toBe(202);
  const usage = await events.until((e) => e.type === "turn_usage" && e.usage.turn === 2);
  expect(usage.usage).toMatchObject({ model: "claude-haiku-4-5", context: { limit: 200_000 } });
  await events.until((e) => e.type === "turn_ended" && e.turn === 2);
  events.cancel();
  // A page opened now sees the switch in the exchange, and the session as it runs now.
  const late = await stream(id);
  const opened = await late.until((e) => e.type === "stream_opened");
  late.cancel();
  expect(opened.session).toMatchObject({ model: "claude-haiku-4-5", modelChoice: { thinking: "low" } });
  expect(opened.exchange.find((item: any) => item.kind === "model_changed")).toMatchObject({ text: "Switched to claude-haiku-4-5 (Anthropic), thinking low, 200k context" });
  expect(fake.requests.map((r) => r.json.model)).toEqual(["claude-sonnet-4-5", "claude-haiku-4-5"]);
  expect(fake.requests[1]!.json.thinking?.type).toBe("enabled");
  expect(checkRecord(recordOf(id))).toEqual([]);
}, 30_000);

test("a session can be started with a thinking level, checked against the model as a switch is", async () => {
  const begin = (fields: Record<string, unknown>) => post("/api/sessions", { provider: "anthropic", model: "claude-haiku-4-5", cwd: box.work, permissionLevel: "ask", ...fields });
  expect((await begin({ thinking: "max" })).status).toBe(400);
  expect((await begin({ contextWindow: 1_000_000 })).status).toBe(400);
  const started = await begin({ thinking: "high", contextWindow: 200_000 });
  expect(started.status).toBe(201);
  const { id, session } = (await started.json()) as any;
  expect(session.modelChoice).toMatchObject({ thinking: "high", contextLimit: { tokens: 200_000 } });
  expect(recordOf(id)[0].settings.thinking).toBe("high");
}, 30_000);
