import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { sha256 } from "../src/checkpoints/store.ts";

/**
 * The Changes tab's API (milestone eight, ticket 06) over the real `qm serve`
 * and the fake provider: a session edits the developer's file and writes a
 * new one; the changes are listed with their contents, a restore is
 * previewed and carried out, a conflicting file is left alone, and the
 * `restored` event lands in the session's own record, running or ended. The
 * sandbox's cleanup runs the rebuild check (ADR-0013) over every record.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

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

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join("");
const CHANGES = [
  call("r1", "read", { path: "a.txt" }),
  call("e1", "edit", { path: "a.txt", oldText: "line 3\n", newText: "line three\n" }),
  call("w1", "write", { path: "new.txt", content: "made by the session\n" }),
  { chunks: ["Done."] },
];

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** An ended session that, in turn 1, edited line 3 of the developer's `a.txt` and wrote `new.txt`; its id. */
async function endedSession(): Promise<string> {
  writeFileSync(join(box.work, "a.txt"), numbered(20));
  fake.script(...CHANGES);
  const run = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"], "change the files\n", {
    QM_ANTHROPIC_BASE_URL: fake.url,
  });
  expect(run.code).toBe(0);
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  return String(box.records()[0]![0]!.sessionId);
}

const busy = async (id: string) => ((await core!.json(`/api/sessions`)) as any).sessions.find((s: any) => s.id === id)?.live?.busy;
async function idle(id: string): Promise<void> {
  for (let i = 0; i < 1500 && (await busy(id)); i++) await Bun.sleep(10);
}

/** A session running in the core whose first turn made the same changes; its id. */
async function runningSession(): Promise<string> {
  writeFileSync(join(box.work, "a.txt"), numbered(20));
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  expect(started.status).toBe(201);
  const id = ((await started.json()) as any).id;
  fake.script(...CHANGES);
  expect((await post(`/api/sessions/${id}/messages`, { text: "change the files" })).status).toBe(202);
  await idle(id);
  expect(readFileSync(join(box.work, "new.txt"), "utf8")).toBe("made by the session\n");
  return id;
}

const restoredOf = () => box.records().flat().filter((event) => event.type === "restored");

test("the changes: each turn's files, by whom, with their contents before and after; no git said so", async () => {
  const id = await endedSession();
  const view = await core!.json(`/api/sessions/${id}/changes`);
  expect(view.git).toBe(false);
  expect(view.restores).toEqual([]);
  expect(view.turns).toHaveLength(1);
  expect(view.turns[0]).toMatchObject({
    turn: 1,
    files: [
      {
        path: "a.txt",
        by: ["edit"],
        toolCallIds: ["e1"],
        before: sha256(numbered(20)),
        after: sha256(numbered(20).replace("line 3\n", "line three\n")),
        stored: true,
        beforeText: numbered(20),
        afterText: numbered(20).replace("line 3\n", "line three\n"),
      },
      { path: "new.txt", by: ["write"], before: null, beforeText: null, afterText: "made by the session\n" },
    ],
  });
}, 60_000);

test("a folder in git says so", async () => {
  const git = Bun.spawnSync(["git", "init", "-q"], { cwd: box.work });
  expect(git.exitCode).toBe(0);
  const id = await endedSession();
  expect((await core!.json(`/api/sessions/${id}/changes`)).git).toBe(true);
}, 60_000);

test("a turn's restore: previewed first, nothing written; then the applied files written, a conflicting one left as it is, and recorded", async () => {
  const id = await endedSession();
  // The developer changes the line the session changed: a conflict.
  const developers = numbered(20).replace("line 3\n", "line three, and the developer's\n");
  writeFileSync(join(box.work, "a.txt"), developers);

  expect((await post(`/api/sessions/${id}/restore/plan`, {})).status).toBe(400);
  expect((await post(`/api/sessions/${id}/restore/plan`, { turn: 2 })).status).toBe(404);
  const planned = await post(`/api/sessions/${id}/restore/plan`, { turn: 1 });
  expect(planned.status).toBe(200);
  const plan = (await planned.json()) as any;
  expect(plan.turn).toBe(1);
  expect(typeof plan.planToken).toBe("string");
  expect(plan.files).toHaveLength(2);
  expect(plan.files[0]).toMatchObject({ path: "a.txt", result: "conflict" });
  expect(plan.files[0].conflicts[0].changeDid).toContain("+line three");
  expect(plan.files[0].conflicts[0].fileNow).toContain("line three, and the developer's");
  expect(plan.files[1]).toMatchObject({ path: "new.txt", result: "applied", now: "made by the session\n", content: null });
  // The preview wrote nothing.
  expect(existsSync(join(box.work, "new.txt"))).toBe(true);
  expect(restoredOf()).toHaveLength(0);

  expect((await post(`/api/sessions/${id}/restore`, { planToken: "nope" })).status).toBe(409);
  const done = await post(`/api/sessions/${id}/restore`, { planToken: plan.planToken });
  expect(done.status).toBe(200);
  expect(((await done.json()) as any).files).toMatchObject([
    { path: "a.txt", result: "conflict" },
    { path: "new.txt", result: "applied", after: null },
  ]);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe(developers);
  expect(existsSync(join(box.work, "new.txt"))).toBe(false);
  // Used once.
  expect((await post(`/api/sessions/${id}/restore`, { planToken: plan.planToken })).status).toBe(409);

  const events = box.records()[0]!;
  expect(events.at(-1)).toMatchObject({ type: "restored", turn: 1, toolCallIds: ["e1", "w1"] });
  expect(events.at(-1)!.seq).toBe(events.at(-2)!.seq + 1);
  expect((await core!.json(`/api/sessions/${id}/changes`)).restores).toEqual([{ turn: 1, applied: 1, conflict: 1, skipped: 0, changed: 0 }]);
}, 60_000);

test("a file's restore keeps the developer's other edits; a file changed after the preview is left alone", async () => {
  const id = await endedSession();
  const developers = numbered(20).replace("line 3\n", "line three\n").replace("line 18\n", "the developer's line 18\n");
  writeFileSync(join(box.work, "a.txt"), developers);
  const plan = (await (await post(`/api/sessions/${id}/restore/plan`, { turn: 1, file: "a.txt" })).json()) as any;
  expect(plan.files).toHaveLength(1);
  expect(plan.files[0]).toMatchObject({ path: "a.txt", result: "applied", now: developers, content: numbered(20).replace("line 18\n", "the developer's line 18\n") });
  const done = (await (await post(`/api/sessions/${id}/restore`, { planToken: plan.planToken })).json()) as any;
  expect(done.files).toMatchObject([{ path: "a.txt", result: "applied" }]);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe(numbered(20).replace("line 18\n", "the developer's line 18\n"));
  expect(existsSync(join(box.work, "new.txt"))).toBe(true);

  // Previewed, then changed before the confirm: not written.
  const again = (await (await post(`/api/sessions/${id}/restore/plan`, { turn: 1, file: "new.txt" })).json()) as any;
  writeFileSync(join(box.work, "new.txt"), "changed meanwhile\n");
  const late = (await (await post(`/api/sessions/${id}/restore`, { planToken: again.planToken })).json()) as any;
  expect(late.files).toMatchObject([{ path: "new.txt", result: "changed" }]);
  expect(readFileSync(join(box.work, "new.txt"), "utf8")).toBe("changed meanwhile\n");
  expect(restoredOf()).toHaveLength(2);
}, 60_000);

test("a running session: refused while its turn runs; between turns recorded through its own record", async () => {
  const id = await runningSession();
  const plan = (await (await post(`/api/sessions/${id}/restore/plan`, { turn: 1 })).json()) as any;
  expect(plan.files.map((f: any) => f.result)).toEqual(["applied", "applied"]);

  fake.script({ chunks: ["Thinking ", "it over."], holdLast: true });
  expect((await post(`/api/sessions/${id}/messages`, { text: "carry on" })).status).toBe(202);
  for (let i = 0; i < 1500 && !(await busy(id)); i++) await Bun.sleep(10);
  const refused = await post(`/api/sessions/${id}/restore`, { planToken: plan.planToken });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as any).error).toBe("A turn is running in this session. Restore when it ends.");
  expect(existsSync(join(box.work, "new.txt"))).toBe(true);
  fake.release();
  await idle(id);

  const done = await post(`/api/sessions/${id}/restore`, { planToken: plan.planToken });
  expect(done.status).toBe(200);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe(numbered(20));
  expect(existsSync(join(box.work, "new.txt"))).toBe(false);
  const [restored] = restoredOf();
  expect(restored).toMatchObject({ turn: 1, toolCallIds: ["e1", "w1"], files: [{ result: "applied" }, { result: "applied" }] });

  // The session goes on after it, numbered on, and ends cleanly; the rebuild check runs at cleanup.
  fake.script({ chunks: ["Restored, I see."] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "what now?" })).status).toBe(202);
  await idle(id);
  expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);
  const events = box.records()[0]!;
  expect(events.map((event) => event.seq)).toEqual(events.map((_, i) => i));
  expect(events.at(-1)!.type).toBe("session_end");
}, 60_000);

test("only the preview's existing conflict can open in an editor and invalid choices write nothing", async () => {
  const id = await endedSession();
  await core!.stop();
  const log = join(box.home, "..", "opened.jsonl");
  const opener = `"${process.execPath}" run "${join(import.meta.dir, "fake-editor.ts")}"`;
  core = await serve(box, { QM_OPEN_COMMAND: opener, QM_TEST_EDITOR_LOG: log });
  const path = join(box.work, "a.txt");
  const developer = numbered(20).replace("line 3\n", "new work\n");
  writeFileSync(path, developer);
  const url = "/api/sessions/" + id + "/restore";
  const { planToken } = await (await post(url + "/plan", { turn: 1 })).json() as { planToken: string };
  expect((await post(url, { planToken, partialFiles: ["a.txt"] })).status).toBe(400);
  expect((await post(url, { planToken, partialFiles: true })).status).toBe(400);
  expect((await post(url + "/editor", { planToken, file: "new.txt" })).status).toBe(400);
  expect((await post(url + "/editor", { planToken, file: "../outside.txt" })).status).toBe(400);
  expect((await post(url + "/editor", { planToken: "expired", file: "a.txt" })).status).toBe(409);
  expect((await post(url + "/editor", { planToken, file: "a.txt" })).status).toBe(200);
  for (let i = 0; i < 200 && !existsSync(log); i++) await Bun.sleep(25);
  expect(JSON.parse(readFileSync(log, "utf8").trim())).toEqual({ path, before: developer });
  expect(existsSync(join(box.work, "new.txt"))).toBe(true);
  expect(restoredOf()).toHaveLength(0);
}, 60_000);
