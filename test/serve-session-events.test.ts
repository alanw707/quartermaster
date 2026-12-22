import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * What the app's sidebar and new-session form read from `qm serve`
 * (milestone four, ticket 08): the session list's change stream, the recent
 * folders, and the settings' start defaults.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function start(cwd = box.work, permissionLevel = "ask"): Promise<string> {
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd, permissionLevel });
  expect(response.status).toBe(201);
  return ((await response.json()) as any).id;
}

/** Open the session list's stream; `until` waits for an event that fits. */
async function listStream() {
  const response = await core!.api("/api/sessions/events");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toStartWith("text/event-stream");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: any[] = [];
  let buffered = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffered += decoder.decode(value, { stream: true });
      for (let i = buffered.indexOf("\n\n"); i >= 0; i = buffered.indexOf("\n\n")) {
        const block = buffered.slice(0, i);
        buffered = buffered.slice(i + 2);
        expect(block).toStartWith("data: ");
        events.push(JSON.parse(block.slice("data: ".length)));
      }
    }
  })();
  return {
    events,
    async until(fits: (event: any) => boolean, ms = 15_000): Promise<any> {
      for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(10)) {
        const found = events.find(fits);
        if (found) return found;
      }
      throw new Error(`no such event; got ${JSON.stringify(events)}`);
    },
    cancel: () => reader.cancel(),
  };
}

test("the list's stream opens with the list, then tells each session started, each change in where it stands, and its end", async () => {
  fake.script({ chunks: ["Hello."], usage: { input: 10, output: 2 } });
  expect((await box.run(SONNET, "hi\n", { QM_ANTHROPIC_BASE_URL: fake.url })).code).toBe(0);
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });

  const list = await listStream();
  const snapshot = await list.until((e) => e.type === "snapshot");
  expect(snapshot.sessions).toHaveLength(1);
  expect(snapshot.sessions[0]).toMatchObject({ status: "ended", endReason: "user_exit", turns: 1, title: "hi" });
  expect(snapshot.sessions[0].live).toBeUndefined();

  const id = await start();
  const started = await list.until((e) => e.type === "started");
  expect(started.session).toMatchObject({ id, status: "running", cwd: box.work, model: "claude-sonnet-4-5", live: { status: "running", busy: false } });
  // Untitled until its first message.
  expect(started.session.title).toBeUndefined();

  // A write asks first: running, then waiting for permission, then running again once allowed, then idle.
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "a.txt", content: "a\n" } } },
    { chunks: ["Written."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "write it" })).status).toBe(202);
  const waiting = await list.until((e) => e.type === "status" && e.id === id && e.status === "waiting" && e.busy);
  // The stream says what it waits for (a dialog's wait is not told as a permission prompt's).
  expect(waiting.waitingFor).toEqual({ kind: "permission" });
  // The list says so too.
  const listed = (await core.json("/api/sessions")).sessions.find((s: any) => s.id === id);
  expect(listed.live).toEqual({ status: "waiting", busy: true, waitingFor: { kind: "permission" } });
  expect((await post(`/api/sessions/${id}/permissions/toolu_w1`, { answer: "allow" })).status).toBe(200);
  await list.until((e) => e.type === "status" && e.id === id && e.status === "running" && !e.busy);
  const statuses = list.events.filter((e) => e.type === "status").map((e) => `${e.status}${e.busy ? " busy" : ""}${e.writing ? " writing" : ""}`);
  // The write recorded a file_changed: the session is marked as writing until its next turn starts (milestone eight, ticket 08).
  expect(statuses).toEqual(["running busy", "waiting busy", "running busy", "running busy writing", "running writing"]);
  // Its first message titles it, once.
  const titled = list.events.filter((e) => e.type === "changed" && e.session.id === id);
  expect(titled).toHaveLength(1);
  expect(titled[0].session).toMatchObject({ title: "write it", status: "running" });

  expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);
  const ended = await list.until((e) => e.type === "ended");
  expect(ended).toMatchObject({ id, reason: "user_exit", session: { id, status: "ended", endReason: "user_exit", turns: 1 } });
  expect(ended.session.live).toBeUndefined();

  // Continued, it is started again, under the same id.
  expect((await post(`/api/sessions/${id}/continue`)).status).toBe(201);
  const again = await list.until((e) => e.type === "started" && e.session.continued === 1);
  expect(again.session).toMatchObject({ id, status: "running", live: { status: "running", busy: false } });
  await list.cancel();
});

test("writing: a turn that changes a file marks its session, until the next turn starts (milestone eight, ticket 08)", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const list = await listStream();
  await list.until((e) => e.type === "snapshot");
  const id = await start(box.work, "allow-edits");

  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "a.txt", content: "a\n" } } },
    { chunks: ["Written."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "write it" })).status).toBe(202);
  await list.until((e) => e.type === "status" && e.id === id && e.busy && e.writing);
  // Still marked once the turn is over: the mark is the turn's, kept until the next one starts.
  await list.until((e) => e.type === "status" && e.id === id && !e.busy && e.writing);
  const listed = (await core.json("/api/sessions")).sessions.find((s: any) => s.id === id);
  expect(listed.live).toEqual({ status: "running", busy: false, writing: true });

  // The next turn changes nothing: the mark clears as it starts, in the same status as its start.
  const before = list.events.length;
  fake.script({ chunks: ["Nothing to change."] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "just talk" })).status).toBe(202);
  await list.until((e) => list.events.indexOf(e) >= before && e.type === "status" && e.id === id && !e.busy);
  const later = list.events.slice(before).filter((e) => e.type === "status" && e.id === id);
  expect(later.map((e) => `${e.busy ? "busy" : "idle"}${e.writing ? " writing" : ""}`)).toEqual(["busy", "idle"]);
  expect((await core.json("/api/sessions")).sessions.find((s: any) => s.id === id).live).toEqual({ status: "running", busy: false });
  await list.cancel();
});

test("the list's stream needs the token, and its path is never taken for a session id", async () => {
  core = await serve(box);
  expect((await core.api("/api/sessions/events", { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
  const response = await core.api("/api/sessions/events");
  expect(response.status).toBe(200);
  await response.body!.cancel();
});

test("the recent folders: the last 10 used, most recent first, each once, those gone left out", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(await core.json("/api/folders/recent")).toEqual({ folders: [] });

  const folders = Array.from({ length: 12 }, (_, i) => {
    const folder = join(box.work, `project-${i}`);
    mkdirSync(folder);
    return folder;
  });
  for (const folder of folders) await start(folder);
  // Used again (named in other letters, as Windows allows): it moves to the front, once.
  await start(folders[5]!.toUpperCase());

  const recent = (await core.json("/api/folders/recent")).folders as string[];
  expect(recent).toHaveLength(10);
  expect(recent[0]).toBe(folders[5]!.toUpperCase());
  expect(recent.slice(1)).toEqual([11, 10, 9, 8, 7, 6, 4, 3, 2].map((i) => folders[i]!));
  const file = JSON.parse(readFileSync(join(box.home, "recent-folders.json"), "utf8"));
  expect(file.folders).toEqual(recent);

  rmSync(folders[11]!, { recursive: true, force: true });
  expect((await core.json("/api/folders/recent")).folders).not.toContain(folders[11]);
});

test("the start defaults are the settings' provider, model and permission level, the project's with its folder", async () => {
  core = await serve(box);
  expect(await core.json("/api/start-defaults")).toEqual({
    provider: null,
    model: null,
    permissionLevel: "yolo",
    thinking: "medium",
    sandbox: false,
    projectFolder: box.projects,
    sources: { provider: "default", model: "default", permissionLevel: "default", thinking: "default" },
  });

  writeFileSync(join(box.home, "config.json"), JSON.stringify({ provider: "anthropic", model: "claude-haiku-4-5", permissionLevel: "allow-edits", thinking: "high" }));
  mkdirSync(join(box.work, ".quartermaster"));
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ model: "claude-3-haiku-20240307" }));

  expect(await core.json("/api/start-defaults")).toMatchObject({ provider: "anthropic", model: "claude-haiku-4-5", permissionLevel: "allow-edits" });
  expect(await core.json(`/api/start-defaults?cwd=${encodeURIComponent(box.work)}`)).toEqual({
    provider: "anthropic",
    model: "claude-3-haiku-20240307",
    permissionLevel: "allow-edits",
    thinking: "high",
    sandbox: false,
    projectFolder: box.projects,
    sources: { provider: "user", model: "project", permissionLevel: "user", thinking: "user" },
  });

  writeFileSync(join(box.home, "config.json"), "{ not json");
  const broken = await core.api("/api/start-defaults");
  expect(broken.status).toBe(400);
  expect(((await broken.json()) as any).file).toBe(join(box.home, "config.json"));
});
