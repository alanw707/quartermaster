import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Milestone eight's done-when test (story 17; ADR-0021), over the real `qm serve`, the fake provider
 * and a real git repository:
 *
 * 1. Two sessions edit one repository: one in a worktree of its own, one in the folder.
 * 2. The developer then changes, in the folder, a line the folder session changed (an overlap) and
 *    a line of another file it changed, far from its change (no overlap).
 * 3. `qm serve` stops and starts again on the same home.
 * 4. Path A: restoring the folder session's turn that does not overlap applies, and keeps the
 *    developer's work and the worktree session's byte for byte.
 *    Path B: restoring its turn that overlaps stops at a conflict, and no file is written.
 *
 * The sandbox's cleanup runs the rebuild check (ADR-0013) over every record.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = { provider: "anthropic", model: "claude-sonnet-4-5" };

let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join("");
const ORIGINAL = numbered(12);

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  git(box.work, "init", "-q", "-b", "main");
  git(box.work, "config", "core.autocrlf", "false");
  writeFileSync(join(box.work, "one.txt"), ORIGINAL);
  writeFileSync(join(box.work, "two.txt"), ORIGINAL);
  git(box.work, "add", "-A");
  git(box.work, "commit", "-q", "-m", "first");
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const env = () => ({ QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
const post = (path: string, body: unknown = {}) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const recordOf = (id: string) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));

async function start(workIn: "folder" | "worktree"): Promise<{ id: string; cwd: string }> {
  const response = await post("/api/sessions", { ...SONNET, cwd: box.work, permissionLevel: "allow-edits", workIn });
  const body: any = await response.json();
  if (response.status !== 201) throw new Error(`start: ${response.status} ${JSON.stringify(body)}`);
  return { id: body.id, cwd: body.session.cwd };
}

/** Send a message and wait until the session's record has its `turns`th turn over. */
async function turn(id: string, text: string, turns: number) {
  expect((await post(`/api/sessions/${id}/messages`, { text })).status).toBe(202);
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; await Bun.sleep(20)) {
    if (recordOf(id).filter((e) => e.type === "turn_usage").length >= turns) return;
  }
  throw new Error(`turn ${turns} of ${id} did not end: ${JSON.stringify(recordOf(id).map((e) => e.type))}`);
}

/** Every file's bytes, by path, to compare byte for byte. */
const bytesOf = (paths: string[]) => Object.fromEntries(paths.map((path) => [path, readFileSync(path).toString("base64")]));

test("two sessions, a developer's overlapping change and a restart: a restore keeps everyone else's work, or stops at a conflict with nothing written", async () => {
  core = await serve(box, env());

  // 1. The folder session: turn 1 changes line 2 of one.txt, turn 2 line 2 of two.txt.
  const folder = await start("folder");
  expect(folder.cwd).toBe(box.work);
  fake.script(call("f1r", "read", { path: "one.txt" }), call("f1e", "edit", { path: "one.txt", oldText: "line 2\n", newText: "folder 2\n" }), { chunks: ["Done."] });
  await turn(folder.id, "change one", 1);
  fake.script(call("f2r", "read", { path: "two.txt" }), call("f2e", "edit", { path: "two.txt", oldText: "line 2\n", newText: "folder 2\n" }), { chunks: ["Done."] });
  await turn(folder.id, "change two", 2);

  // The worktree session, in a worktree of its own: the same lines of the same files, and a new file.
  const tree = await start("worktree");
  expect(tree.cwd).not.toBe(box.work);
  fake.script(
    call("t1r", "read", { path: "one.txt" }),
    call("t1e", "edit", { path: "one.txt", oldText: "line 2\n", newText: "tree 2\n" }),
    call("t1w", "write", { path: "tree.txt", content: "made in the worktree\n" }),
    { chunks: ["Done."] },
  );
  await turn(tree.id, "change one too", 1);
  const treeFiles = [join(tree.cwd, "one.txt"), join(tree.cwd, "two.txt"), join(tree.cwd, "tree.txt")];
  expect(readFileSync(treeFiles[0]!, "utf8")).toBe(ORIGINAL.replace("line 2\n", "tree 2\n"));
  const treeBytes = bytesOf(treeFiles);

  for (const id of [folder.id, tree.id]) expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);

  // 2. The developer: line 2 of one.txt, which the folder session changed in turn 1 (an overlap),
  //    and line 10 of two.txt, far from its change in turn 2 (none).
  const one = join(box.work, "one.txt");
  const two = join(box.work, "two.txt");
  const devOne = ORIGINAL.replace("line 2\n", "developer 2\n");
  const devTwo = ORIGINAL.replace("line 2\n", "folder 2\n").replace("line 10\n", "developer 10\n");
  expect(readFileSync(one, "utf8")).toBe(ORIGINAL.replace("line 2\n", "folder 2\n"));
  writeFileSync(one, devOne);
  writeFileSync(two, devTwo);

  // 3. The core restarts on the same home.
  expect(await core.stop()).toBe(0);
  core = await serve(box, env());
  const changes = await core.json(`/api/sessions/${folder.id}/changes`);
  expect(changes.git).toBe(true);
  expect(changes.turns.map((t: any) => [t.turn, t.files.map((f: any) => f.path)])).toEqual([[1, ["one.txt"]], [2, ["two.txt"]]]);

  // 4A. Restoring turn 2 (two.txt): the developer's line 10 does not overlap, so it applies.
  const planA = await post(`/api/sessions/${folder.id}/restore/plan`, { turn: 2 });
  expect(planA.status).toBe(200);
  const previewA: any = await planA.json();
  expect(previewA.files.map((f: any) => [f.path, f.result])).toEqual([["two.txt", "applied"]]);
  // The preview wrote nothing.
  expect(readFileSync(two, "utf8")).toBe(devTwo);
  const doneA = await post(`/api/sessions/${folder.id}/restore`, { planToken: previewA.planToken });
  expect(doneA.status).toBe(200);
  expect(((await doneA.json()) as any).files.map((f: any) => [f.path, f.result])).toEqual([["two.txt", "applied"]]);
  // The session's line is undone; the developer's line survives, byte for byte, and so does every other file.
  expect(readFileSync(two).toString("base64")).toBe(Buffer.from(ORIGINAL.replace("line 10\n", "developer 10\n")).toString("base64"));
  expect(readFileSync(one).toString("base64")).toBe(Buffer.from(devOne).toString("base64"));
  expect(bytesOf(treeFiles)).toEqual(treeBytes);

  // 4B. Restoring turn 1 (one.txt): the developer changed the very line, so it is a conflict, and nothing is written.
  const folderFiles = [one, two];
  const beforeB = bytesOf([...folderFiles, ...treeFiles]);
  const planB = await post(`/api/sessions/${folder.id}/restore/plan`, { turn: 1 });
  expect(planB.status).toBe(200);
  const previewB: any = await planB.json();
  expect(previewB.files.map((f: any) => [f.path, f.result])).toEqual([["one.txt", "conflict"]]);
  const doneB = await post(`/api/sessions/${folder.id}/restore`, { planToken: previewB.planToken });
  expect(doneB.status).toBe(200);
  expect(((await doneB.json()) as any).files.map((f: any) => [f.path, f.result])).toEqual([["one.txt", "conflict"]]);
  expect(bytesOf([...folderFiles, ...treeFiles])).toEqual(beforeB);

  // Both restores are in the folder session's record; the worktree session's record has none, and its files never moved.
  expect(recordOf(folder.id).filter((e) => e.type === "restored").map((e) => [e.turn, e.files.map((f: any) => f.result)])).toEqual([
    [2, ["applied"]],
    [1, ["conflict"]],
  ]);
  expect(recordOf(tree.id).filter((e) => e.type === "restored")).toEqual([]);
  expect(bytesOf(treeFiles)).toEqual(treeBytes);
}, 90_000);
