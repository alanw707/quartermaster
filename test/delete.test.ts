import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Deleting a session: `qm sessions delete <session>` and
 * `DELETE /api/sessions/:id` move its record to the trash
 * (`<home>/trash/sessions/`) and remove the files kept beside it. A session
 * running, in this core or in another process, is refused. A member of a
 * Session Chain can be deleted; the rest of the chain still reads.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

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

/** Run a whole session and return its id. Session ids carry the start second, so wait one out first. */
async function session(): Promise<string> {
  const before = new Set(box.recordFiles());
  await Bun.sleep(1100);
  fake.script({ chunks: ["Hello."], usage: { input: 10, output: 2 } });
  const result = await box.run(SONNET, "hi\n", env);
  expect(result.code).toBe(0);
  const file = box.recordFiles().find((f) => !before.has(f) && f.endsWith(".jsonl"))!;
  return basename(file, ".jsonl");
}

const fileOf = (id: string) => join(box.home, "sessions", `${id}.jsonl`);
const trashOf = (id: string) => join(box.home, "trash", "sessions", `${id}.jsonl`);
const listed = async () => (await box.run(["sessions"])).stdout;

/** Write `started_from` into a record right after its `session_start`, as a start from a Handoff would have. */
function joinTo(id: string, from: string): void {
  const lines = readFileSync(fileOf(id), "utf8").trimEnd().split("\n").map((l) => JSON.parse(l));
  const startedFrom = { seq: 1, time: lines[0].time, type: "started_from", sessionId: from, text: "## Goal\nGo on." };
  const shifted = lines.slice(1).map((e) => ({ ...e, seq: e.seq + 1 }));
  writeFileSync(fileOf(id), [lines[0], startedFrom, ...shifted].map((e) => JSON.stringify(e)).join("\n") + "\n");
}

/** A process id that is no longer running: a child that has exited. */
async function deadPid(): Promise<number> {
  const child = Bun.spawn([process.execPath, "-e", "0"], { stdout: "ignore", stderr: "ignore" });
  await child.exited;
  return child.pid;
}

const markRunning = (id: string, pid: number) => writeFileSync(join(box.home, "sessions", `${id}.running`), JSON.stringify({ pid }) + "\n");

test("qm sessions delete moves the record to the trash, removes the files beside it, and the list no longer shows it", async () => {
  const id = await session();
  const kept = await session();
  const original = readFileSync(fileOf(id), "utf8");
  // A mark left by a process that is gone, and a claim left behind: removed with it.
  markRunning(id, await deadPid());
  writeFileSync(join(box.home, "sessions", `${id}.start-claim`), "1\n");
  expect(await listed()).toContain(id);

  const result = await box.run(["sessions", "delete", id]);

  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  expect(result.stdout).toBe(`Moved session ${id} to ${trashOf(id)}.\n`);
  expect(existsSync(fileOf(id))).toBe(false);
  expect(readFileSync(trashOf(id), "utf8")).toBe(original);
  expect(readdirSync(join(box.home, "sessions")).filter((name) => name.startsWith(id))).toEqual([]);
  const after = await listed();
  expect(after).not.toContain(id);
  expect(after).toContain(kept);
});

test("a prefix that fits one session deletes it", async () => {
  const id = await session();
  const result = await box.run(["sessions", "delete", id.slice(0, -2)]);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain(`Moved session ${id} to ${trashOf(id)}.`);
});

for (const suffix of [".jsonl", ".draft.txt", ".outputs"]) {
  test(`Trash refuses an existing ${suffix} before moving any session files`, async () => {
    const id = await session();
    const original = readFileSync(fileOf(id), "utf8");
    const live = join(box.home, "sessions", id);
    const trash = join(box.home, "trash", "sessions", id);
    mkdirSync(live + ".outputs");
    writeFileSync(join(live + ".outputs", "proof"), "new output");
    writeFileSync(live + ".draft.txt", "new draft");
    mkdirSync(join(box.home, "trash", "sessions"), { recursive: true });
    if (suffix === ".outputs") mkdirSync(trash + suffix);
    const conflict = suffix === ".outputs" ? join(trash + suffix, "proof") : trash + suffix;
    writeFileSync(conflict, "older evidence");

    const result = await box.run(["sessions", "delete", id]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`Trash already contains ${id}${suffix}`);
    expect(readFileSync(conflict, "utf8")).toBe("older evidence");
    expect(readFileSync(fileOf(id), "utf8")).toBe(original);
    expect(readFileSync(live + ".draft.txt", "utf8")).toBe("new draft");
    expect(readFileSync(join(live + ".outputs", "proof"), "utf8")).toBe("new output");
  });
}

test("an unknown session, or none named, is refused and nothing moves", async () => {
  const id = await session();

  const unknown = await box.run(["sessions", "delete", "19990101-nothing"]);
  expect(unknown.code).toBe(1);
  expect(unknown.stderr).toContain('qm: no session "19990101-nothing"');

  const none = await box.run(["sessions", "delete"]);
  expect(none.code).toBe(1);
  expect(none.stderr).toContain("usage: qm sessions delete <session>");

  const other = await box.run(["sessions", "rename", id]);
  expect(other.code).toBe(1);
  expect(existsSync(fileOf(id))).toBe(true);
  expect(existsSync(join(box.home, "trash"))).toBe(false);
});

test("a session another process is running is refused; once that process is gone it can be deleted", async () => {
  const id = await session();
  // This test's own process stands for the qm running it.
  markRunning(id, process.pid);

  const refused = await box.run(["sessions", "delete", id]);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toBe(`qm: session ${id} is running in another process (${process.pid}); end it before deleting it\n`);
  expect(existsSync(fileOf(id))).toBe(true);

  markRunning(id, await deadPid());
  const deleted = await box.run(["sessions", "delete", id]);
  expect(deleted.code).toBe(0);
  expect(existsSync(trashOf(id))).toBe(true);
});

test("an interrupted session (no session_end, nothing holding it) can be deleted", async () => {
  const id = await session();
  const lines = readFileSync(fileOf(id), "utf8").trimEnd().split("\n");
  writeFileSync(fileOf(id), lines.filter((l) => !l.includes('"type":"session_end"')).join("\n") + "\n");
  expect(await listed()).toContain("interrupted");

  const result = await box.run(["sessions", "delete", id]);

  expect(result.code).toBe(0);
  expect(existsSync(trashOf(id))).toBe(true);
}, 30_000);

test("deleting the middle of a Session Chain leaves the others listed and costed, the chain cut with a notice", async () => {
  const A = await session();
  const B = await session();
  const C = await session();
  joinTo(B, A);
  joinTo(C, B);

  expect((await box.run(["sessions", "delete", B])).code).toBe(0);

  const list = await box.run(["sessions"]);
  expect(list.code).toBe(0);
  expect(list.stdout).toContain(A);
  expect(list.stdout).toContain(C);

  const fromA = await box.run(["cost", A, "--chain"]);
  expect(fromA.code).toBe(0);
  expect(fromA.stdout).toContain("Chain of 1 session");
  const fromC = await box.run(["cost", C, "--chain"]);
  expect(fromC.code).toBe(0);
  expect(fromC.stdout).toContain("Chain of 1 session");
  expect(fromC.stderr).toContain(`qm: note: session ${C} was started from session ${B}, whose record is missing; the chain starts here.`);

  core = await serve(box, env);
  const sessions = (await core.json("/api/sessions")).sessions.map((s: any) => s.id);
  expect(sessions).toEqual([C, A]);
  const chainA = await core.json(`/api/sessions/${A}/chain`);
  expect(chainA.sessions.map((s: any) => s.session.id)).toEqual([A]);
  expect(chainA.next).toBeNull();
  const chainC = await core.json(`/api/sessions/${C}/chain`);
  expect(chainC.sessions.map((s: any) => s.session.id)).toEqual([C]);
  expect(chainC.previous).toBeNull();
  expect(chainC.notices).toEqual([`session ${C} was started from session ${B}, whose record is missing; the chain starts here.`]);
}, 30_000);

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("a Trash collision blocks the entire folder before moving even the first member", async () => {
  const first = await session();
  const last = await session();
  const originals = [first, last].map(id => readFileSync(fileOf(id), "utf8"));
  mkdirSync(join(box.home, "trash", "sessions"), { recursive: true });
  // No live draft: don't accidentally associate a previous incarnation's draft with this record.
  const old = join(box.home, "trash", "sessions", last + ".draft.txt");
  writeFileSync(old, "previous draft");
  core = await serve(box, env);
  const result = await post("/api/session-trash", { target: { folder: box.work }, ids: [first, last], stop: [] });
  expect(result.status).toBe(409);
  expect(await result.text()).toContain(`Trash already contains ${last}.draft.txt`);
  expect(readFileSync(old, "utf8")).toBe("previous draft");
  expect([first, last].map(id => readFileSync(fileOf(id), "utf8"))).toEqual(originals);
  expect(existsSync(trashOf(first))).toBe(false);
  expect(existsSync(trashOf(last))).toBe(false);
}, 30_000);

/** Open the session list's stream; `until` waits for an event that fits. */
async function listStream() {
  const response = await core!.api("/api/sessions/events");
  expect(response.status).toBe(200);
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

test("DELETE /api/sessions/:id: 200 with where it went, 404 for no such session, 409 while running; every list hears it", async () => {
  const past = await session();
  core = await serve(box, env);
  const list = await listStream();
  await list.until((e) => e.type === "snapshot");

  expect((await fetch(`${core.address}/api/sessions/${past}`, { method: "DELETE" })).status).toBe(401);

  const missing = await core.api("/api/sessions/19990101-nothing", { method: "DELETE" });
  expect(missing.status).toBe(404);
  expect(((await missing.json()) as any).error).toContain('no session "19990101-nothing"');

  // A session this core runs.
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(started.status).toBe(201);
  const id = ((await started.json()) as any).id as string;
  const running = await core.api(`/api/sessions/${id}`, { method: "DELETE" });
  expect(running.status).toBe(409);
  expect(await running.json()).toEqual({ error: `session ${id} is running; end it before deleting it`, reason: "running" });
  expect(existsSync(fileOf(id))).toBe(true);

  const deleted = await core.api(`/api/sessions/${past}`, { method: "DELETE" });
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toEqual({ id: past, trashedTo: trashOf(past) });
  expect(existsSync(fileOf(past))).toBe(false);
  expect(await list.until((e) => e.type === "deleted")).toEqual({ type: "deleted", id: past });
  expect((await core.json("/api/sessions")).sessions.map((s: any) => s.id)).toEqual([id]);
  expect((await core.api(`/api/sessions/${past}`)).status).toBe(404);

  // Once ended, the session this core ran can go too.
  expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);
  await list.until((e) => e.type === "ended" && e.id === id);
  expect((await core.api(`/api/sessions/${id}`, { method: "DELETE" })).status).toBe(200);
  await list.until((e) => e.type === "deleted" && e.id === id);
  await list.cancel();
}, 30_000);

test("maintenance separates deleted outputs from shared checkpoint storage and skips links", async () => {
  const id = await session();
  const { statSync, symlinkSync } = await import("node:fs");
  const bytes = statSync(fileOf(id)).size;
  const folder = join(box.home, "sessions", `${id}.outputs`);
  mkdirSync(folder, {recursive:true});
  writeFileSync(join(folder, "example.txt"), "one");
  const shared = join(box.home, "checkpoints", "test", "blobs");
  mkdirSync(shared, {recursive:true});
  writeFileSync(join(shared, "blob"), "shared");
  core = await serve(box);
  const inventory = () => core!.json("/api/maintenance");
  const url = "/api/drafts/" + id;
  const { revision } = await core.json(url);
  const other = await serve(box);
  try {
    const save = (server: Served, text: string) => server.api(url, {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({revision, text})});
    const results = await Promise.all([save(core,"first"), save(other,"other")]);
    expect(results.map(r => r.status).sort()).toEqual([200,409]);
  } finally { await other.stop(); }
  const saved = (await core.json(url)).text;
  const before = await inventory();
  expect(before.drafts).toBe(5);
  expect(before).toMatchObject({records:1, bytes, outputs:3, trashBytes:0, trashOutputs:0});
  expect(before.checkpoints).toBeGreaterThanOrEqual(6);
  expect((await core.api(`/api/sessions/${id}`, {method:"DELETE"})).ok).toBe(true);
  const after = await inventory();
  expect(after).toMatchObject({drafts:0, trashDrafts:5});
  expect(readFileSync(join(box.home,"trash","sessions",id+".draft.txt"),"utf8")).toBe(saved);
  expect(after).toMatchObject({records:0, bytes:0, outputs:0, trashRecords:1, trashBytes:bytes, trashOutputs:3});
  const link = join(box.home, "checkpoints", "linked");
  symlinkSync(shared, link, "junction");
  const skipped = await inventory();
  expect(skipped.unknown).toBeGreaterThan(after.unknown);
  expect(skipped.checkpoints).toBe(after.checkpoints);
}, 30000);
