import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * A worktree per writing session through `qm serve` (milestone eight, ticket 07): the start's
 * `workIn`, its default, the session's facts, and the removal offered at its end.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = { provider: "anthropic", model: "claude-sonnet-4-5" };

let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  git(box.work, "init", "-q", "-b", "main");
  writeFileSync(join(box.work, "a.txt"), "a\n");
  git(box.work, "add", "a.txt");
  git(box.work, "commit", "-q", "-m", "first");
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const startCore = async () => (core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" }));
const post = (path: string, body: unknown) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const get = async (path: string) => (await core!.api(path)).json() as Promise<any>;

async function start(fields: Record<string, unknown> = {}): Promise<{ id: string; session: any }> {
  const response = await post("/api/sessions", { ...SONNET, cwd: box.work, permissionLevel: "allow-edits", ...fields });
  const body: any = await response.json();
  if (response.status !== 201) throw new Error(`start: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

const recordOf = (id: string) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));

/** Send a message and wait for its turn to be recorded as over. */
async function turn(id: string, text: string) {
  expect((await post(`/api/sessions/${id}/messages`, { text })).status).toBe(202);
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await Bun.sleep(20)) {
    if (recordOf(id).some((e) => e.type === "turn_usage")) return;
  }
  throw new Error(`turn of ${id} did not end: ${JSON.stringify(recordOf(id).map((e) => e.type))}`);
}

test("a session started with workIn worktree works in a new worktree on its own branch, the default once another session here writes", async () => {
  await startCore();
  const workIn = (cwd: string) => get(`/api/work-in?cwd=${encodeURIComponent(cwd)}`);

  // A git folder with no session running: the folder is the default.
  const first = await workIn(box.work);
  expect(first.git).toMatchObject({ branch: "main" });
  expect(first.workIn).toBe("folder");
  expect(first.reason).toContain("No other running session");

  // A session in the folder that has written a file makes a worktree the default, and says why.
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "one.txt", content: "one\n" } } },
    { chunks: ["Done."] },
  );
  const writer = await start();
  // Not before it has changed anything.
  expect((await workIn(box.work)).workIn).toBe("folder");
  await turn(writer.id, "write one");
  const second = await workIn(box.work);
  expect(second.workIn).toBe("worktree");
  expect(second.writers).toEqual([writer.id]);
  expect(second.reason).toContain(`Session ${writer.id} is running here and has changed files`);

  // The session in the worktree: its folder is the worktree, named by its short id, on qm/<short id>.
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w2", name: "write", input: { path: "two.txt", content: "two\n" } } },
    { chunks: ["Done."] },
  );
  const head = git(box.work, "rev-parse", "HEAD");
  expect((await start({ workIn: "folder" })).session.cwd).toBe(box.work);
  const inTree = await start();
  const short = inTree.id.split("-").at(-1)!;
  const path = join(box.home, "worktrees", `work-${short}`);
  expect(inTree.session.cwd).toBe(path);
  const startEvent = recordOf(inTree.id)[0];
  expect(startEvent).toMatchObject({ type: "session_start", cwd: path, worktree: { path, branch: `qm/${short}`, startHead: head } });
  expect(git(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(`qm/${short}`);

  await turn(inTree.id, "write two");
  expect(readFileSync(join(path, "two.txt"), "utf8")).toBe("two\n");
  expect(existsSync(join(box.work, "two.txt"))).toBe(false);

  // Its facts name the worktree and branch.
  expect((await get(`/api/sessions/${inTree.id}`)).start.worktree).toMatchObject({ path, branch: `qm/${short}` });
  // A session in the folder has none.
  expect((await get(`/api/sessions/${writer.id}`)).start.worktree).toBeUndefined();
  expect(await get(`/api/sessions/${writer.id}/worktree`)).toEqual({ worktree: null });

  // What is left in it; not removed while it runs, nor once it ends with work left.
  const left = await get(`/api/sessions/${inTree.id}/worktree`);
  expect(left.worktree).toMatchObject({ path, exists: true, leftovers: { commits: 0, uncommitted: 1 }, left: "1 uncommitted file" });
  expect((await post(`/api/sessions/${inTree.id}/worktree/remove`, {})).status).toBe(409);
  expect((await post(`/api/sessions/${inTree.id}/end`, {})).status).toBe(200);
  git(path, "add", "-A");
  git(path, "commit", "-q", "-m", "two");
  const kept = await post(`/api/sessions/${inTree.id}/worktree/remove`, {});
  expect(kept.status).toBe(409);
  expect(((await kept.json()) as any).error).toContain(`1 commit on qm/${short}`);
  expect(existsSync(join(path, "two.txt"))).toBe(true);
  await post(`/api/sessions/${writer.id}/end`, {});
}, 60_000);

test("a worktree session that ends with nothing left has its worktree removed on the developer's yes", async () => {
  await startCore();
  const { id, session } = await start({ workIn: "worktree", permissionLevel: "ask" });
  const path = session.cwd as string;
  expect(existsSync(path)).toBe(true);
  expect((await post(`/api/sessions/${id}/end`, {})).status).toBe(200);
  // Nothing is removed without the yes.
  expect((await get(`/api/sessions/${id}/worktree`)).worktree).toMatchObject({ exists: true, leftovers: { commits: 0, uncommitted: 0 }, left: "nothing" });
  expect(existsSync(path)).toBe(true);

  const removed = await post(`/api/sessions/${id}/worktree/remove`, {});
  expect(removed.status).toBe(200);
  expect(await removed.json()).toEqual({ removed: path, branchRemoved: true });
  expect(existsSync(path)).toBe(false);
  expect(git(box.work, "branch", "--list", "qm/*")).toBe("");
  expect((await get(`/api/sessions/${id}/worktree`)).worktree).toMatchObject({ exists: false, leftovers: null });
}, 60_000);

test("a folder inside the repository works in the same folder of the worktree; a worktree outside git is refused", async () => {
  await startCore();
  mkdirSync(join(box.work, "sub"));
  writeFileSync(join(box.work, "sub", "b.txt"), "b\n");
  git(box.work, "add", "-A");
  git(box.work, "commit", "-q", "-m", "sub");
  const { id, session } = await start({ cwd: join(box.work, "sub"), workIn: "worktree", permissionLevel: "ask" });
  const short = id.split("-").at(-1)!;
  expect(session.cwd).toBe(join(box.home, "worktrees", `work-${short}`, "sub"));
  expect(recordOf(id)[0].worktree.path).toBe(join(box.home, "worktrees", `work-${short}`));
  await post(`/api/sessions/${id}/end`, {});

  const plain = join(box.home, "plain");
  mkdirSync(plain, { recursive: true });
  const refused = await post("/api/sessions", { ...SONNET, cwd: plain, permissionLevel: "ask", workIn: "worktree" });
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as any).error).toContain("not in a git repository");
  expect((await post("/api/sessions", { ...SONNET, cwd: box.work, permissionLevel: "ask", workIn: "elsewhere" })).status).toBe(400);
  expect((await get(`/api/work-in?cwd=${encodeURIComponent(plain)}`)).git).toBeNull();
}, 60_000);

test("qm worktrees lists each worktree with its branch, repository, session and what is left in it", async () => {
  expect((await box.run(["worktrees"])).stdout).toBe(`No worktrees in ${join(box.home, "worktrees")}.\n`);
  await startCore();
  const { id, session } = await start({ workIn: "worktree", permissionLevel: "ask" });
  await post(`/api/sessions/${id}/end`, {});
  writeFileSync(join(session.cwd, "b.txt"), "b\n");
  const short = id.split("-").at(-1)!;

  const listed = await box.run(["worktrees"]);
  expect(listed.code).toBe(0);
  expect(listed.stdout).toBe(
    [
      session.cwd,
      `  branch qm/${short}, worktree of ${box.work}`,
      `  session ${id} (ended)`,
      "  left in it: 1 uncommitted file",
      "",
    ].join("\n"),
  );
  expect((await box.run(["worktrees", "extra"])).code).toBe(1);
}, 60_000);

/** The session list's stream (`GET /api/sessions/events`): its events so far, and a wait for one that fits. */
async function listStream() {
  const response = await core!.api("/api/sessions/events");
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
        events.push(JSON.parse(buffered.slice("data: ".length, i)));
        buffered = buffered.slice(i + 2);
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

test("the list's stream tells each folder's branch and worktree: after its snapshot, and as a session there starts or ends (ticket 08)", async () => {
  await startCore();
  // A session in the folder before the page opens, so the snapshot lists it.
  const before = await start({ permissionLevel: "ask" });
  await post(`/api/sessions/${before.id}/end`, {});

  const list = await listStream();
  await list.until((e) => e.type === "snapshot");
  const first = await list.until((e) => e.type === "folders");
  expect(first.folders).toEqual({ [box.work]: { branch: "main" } });

  // A session in a new worktree groups under the worktree's folder, which is told as a worktree of the repository on its own branch.
  const inTree = await start({ workIn: "worktree", permissionLevel: "ask" });
  const path = inTree.session.cwd as string;
  const started = await list.until((e) => e.type === "started" && e.session.id === inTree.id);
  expect(started.session.cwd).toBe(path);
  const told = await list.until((e) => e.type === "folders" && path in e.folders);
  expect(told.folders[path]).toEqual({ branch: `qm/${inTree.id.split("-").at(-1)}`, worktreeOf: box.work, repo: basename(box.work) });

  // A branch switched outside Quartermaster shows when a session in that folder next starts or ends; nothing polls.
  git(box.work, "switch", "-q", "-c", "feature");
  const count = list.events.filter((e) => e.type === "folders").length;
  await Bun.sleep(200);
  expect(list.events.filter((e) => e.type === "folders").length).toBe(count);
  const second = await start({ permissionLevel: "ask" });
  const after = await list.until((e) => e.type === "folders" && e.folders[box.work]?.branch === "feature");
  expect(after.folders).toEqual({ [box.work]: { branch: "feature" } });

  // An end tells its folder again.
  expect((await post(`/api/sessions/${inTree.id}/end`, {})).status).toBe(200);
  await list.until((e) => e.type === "ended" && e.id === inTree.id);
  await list.until((e) => e.type === "folders" && list.events.indexOf(e) > list.events.indexOf(after) && path in e.folders);
  await post(`/api/sessions/${second.id}/end`, {});
  await list.cancel();
}, 60_000);

test("review keeps ignored files and never removes a replacement branch", async () => {
  await startCore();
  writeFileSync(join(box.work, ".gitignore"), "private.log\n");
  git(box.work, "add", ".gitignore");
  git(box.work, "commit", "-qm", "ignore local output");
  const { id, session } = await start({ workIn: "worktree", permissionLevel: "ask" });
  await post(`/api/sessions/${id}/end`, {});
  const remove = () => post(`/api/sessions/${id}/worktree/remove`, {});
  const file = join(session.cwd, "private.log");
  writeFileSync(file, "must survive");
  expect((await remove()).status).toBe(409);
  expect(readFileSync(file, "utf8")).toBe("must survive");
  const { unlinkSync } = await import("node:fs");
  unlinkSync(file);
  git(session.cwd, "switch", "-c", "user-branch");
  expect((await remove()).status).toBe(409);
  expect(existsSync(session.cwd)).toBe(true);
}, 30000);
