import { afterEach, beforeEach, expect, test } from "bun:test";
import { MessageQueue } from "../src/queue.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Steering and follow-ups through `qm serve` (milestone five, ticket 05): the
 * queue routes, `queue_changed` on the stream, delivery, and the queue handed
 * back on interrupt.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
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

const call = (method: string, path: string, body?: unknown) =>
  core!.api(path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function start(): Promise<string> {
  const response = await call("POST", "/api/sessions", { ...SONNET, cwd: box.work, permissionLevel: "ask" });
  const body: any = await response.json();
  if (response.status !== 201) throw new Error(`start: ${response.status} ${JSON.stringify(body)}`);
  return body.id;
}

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
  };
}

const recordOf = (id: string) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const asked = (e: any) => e.type === "permission_asked";
const ended = (e: any) => e.type === "turn_ended";

test("promotion preserves edits, screenshots and other messages, and cannot deliver twice", () => {
  const queue = new MessageQueue();
  queue.openForTurn();
  const later = queue.add("later", "followUp");
  const now = queue.add("now", "followUp", undefined, [{ type: "image", mimeType: "image/png", data: "abcd" }]);
  const extension = queue.add("extension", "followUp", "example");
  expect(queue.edit(now.id, "updated")).toBe(true);
  expect(queue.promote(extension.id)).toBe(false);
  expect(queue.promote(now.id)).toBe(true);
  expect(queue.promote(now.id)).toBe(false);
  expect(queue.take(["steer"])).toEqual([{ ...now, text: "updated", kind: "steer" }]);
  expect(queue.promote(now.id)).toBe(false);
  expect(queue.close()).toEqual([later, extension]);
});

test("queued messages can be added, edited and removed while a tool call waits, and are delivered after its result", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_1", name: "shell", input: { command: "echo hi" } } },
    { chunks: ["Steered."] },
    { chunks: ["Followed up."] },
  );
  await startCore();
  const id = await start();
  const events = await stream(id);

  // With no turn running there is nothing to take a queued message.
  const idle = await call("POST", `/api/sessions/${id}/queue`, { text: "too early", kind: "steer" });
  expect(idle.status).toBe(409);

  await call("POST", `/api/sessions/${id}/messages`, { text: "run it" });
  const prompt = await events.until(asked);

  const steer: any = await (await call("POST", `/api/sessions/${id}/queue`, { text: "use bash", kind: "steer" })).json();
  const follow: any = await (await call("POST", `/api/sessions/${id}/queue`, { text: "then sumarise", kind: "followUp" })).json();
  const dropped: any = await (await call("POST", `/api/sessions/${id}/queue`, { text: "never mind", kind: "steer" })).json();
  expect((await call("POST", `/api/sessions/${id}/queue`, { text: "x", kind: "later" })).status).toBe(400);
  expect((await call("POST", `/api/sessions/${id}/queue`, { text: "  ", kind: "steer" })).status).toBe(400);

  const edited = await call("PUT", `/api/sessions/${id}/queue/${follow.id}`, { text: "then summarise" });
  expect(await edited.json()).toEqual({ id: follow.id, text: "then summarise" });
  expect((await call("DELETE", `/api/sessions/${id}/queue/${dropped.id}`)).status).toBe(200);
  expect((await call("DELETE", `/api/sessions/${id}/queue/${dropped.id}`)).status).toBe(404);

  // The stream told every change; the last holds the queue as it stands.
  const changes = events.events.filter((e) => e.type === "queue_changed");
  expect(changes.at(-1).items).toEqual([
    { id: steer.id, text: "use bash", kind: "steer" },
    { id: follow.id, text: "then summarise", kind: "followUp" },
  ]);
  // Nothing queued is in the record.
  expect(JSON.stringify(recordOf(id))).not.toContain("use bash");

  await call("POST", `/api/sessions/${id}/permissions/${prompt.toolCallId}`, { answer: "allow" });
  await events.until(ended);

  expect(fake.requests).toHaveLength(3);
  expect(JSON.stringify(fake.requests[1]!.json.messages.at(-1))).toContain("use bash");
  expect(JSON.stringify(fake.requests[2]!.json.messages.at(-1))).toContain("then summarise");
  expect(events.events.filter((e) => e.type === "message_delivered").map((e) => [e.text, e.delivery])).toEqual([
    ["use bash", "steer"],
    ["then summarise", "followUp"],
  ]);
  const users = recordOf(id).filter((e) => e.type === "user_message");
  expect(users.map((e) => e.delivery)).toEqual([undefined, "steer", "followUp"]);
  // Taken: an edit now finds nothing.
  expect((await call("PUT", `/api/sessions/${id}/queue/${steer.id}`, { text: "late" })).status).toBe(404);
}, 30_000);

test("an interrupt hands the queue back in the interrupted event", async () => {
  fake.script({ chunks: [], toolUse: { id: "toolu_1", name: "shell", input: { command: "echo hi" } } });
  await startCore();
  const id = await start();
  const events = await stream(id);
  await call("POST", `/api/sessions/${id}/messages`, { text: "run it" });
  await events.until(asked);
  await call("POST", `/api/sessions/${id}/queue`, { text: "keep me", kind: "followUp" });

  // A page opening now sees the queue as it stands.
  const opened = await stream(id);
  const first = await opened.until((e) => e.type === "stream_opened");
  expect(first.session.queue.map((item: any) => item.text)).toEqual(["keep me"]);

  expect(await (await call("POST", `/api/sessions/${id}/interrupt`, {})).json()).toEqual({ outcome: "interrupted" });
  const interrupted = await events.until((e) => e.type === "interrupted");
  expect(interrupted.queue.map((item: any) => [item.text, item.kind])).toEqual([["keep me", "followUp"]]);
  expect(interrupted.cli.err).toContain("qm: not sent: keep me");
  await events.until(ended);
  expect(JSON.stringify(recordOf(id))).not.toContain("keep me");
}, 30_000);
