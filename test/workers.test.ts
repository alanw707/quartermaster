import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEvents, type SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Milestone ten's done-when test (ticket 08; every story; ADR-0023), end to end through `qm serve` as the app
 * drives it: its HTTP API and the chief's live stream, over the fake provider, in a temporary git repository
 * whose one check is a real `bun test` suite read per test (`format: "bun"`).
 *
 * 1. A chief delegates three write jobs at once. Two workers finish independent parts (different files), each
 *    reporting its diff and a passing verdict. The third is cancelled through the cancel route while it runs,
 *    and loses nothing: its worktree, branch and record are kept, and its report holds what it had.
 * 2. The Combined view shows each worker's diff, verdict and cost, with no conflict between the two finished
 *    workers; the Session Tree shows the four sessions and their total cost.
 * 3. Accepting both (plan, then apply) gives the chief's folder both changes, byte for byte, and the chief's
 *    checks run after the accepts: verified.
 * 4. The cancelled worker's work can still be accepted or discarded later: its accept plans cleanly; discarded,
 *    its worktree and branch are gone.
 * 5. Every record, the chief's and the three workers', passes the rebuild check (the sandbox's cleanup).
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const TESTS = { name: "tests", command: "bun test", format: "bun" };

const MATH = "export const add = (a: number, b: number) => a + b;\n";
const MATH_TEST = ['import { expect, test } from "bun:test";', 'import { add } from "./math.ts";', 'test("adds", () => expect(add(2, 3)).toBe(5));', ""].join("\n");

// Worker A's part: a new greet module and its test.
const GREET = "export const greet = (name: string) => `Hello, ${name}!`;\n";
const GREET_TEST = ['import { expect, test } from "bun:test";', 'import { greet } from "./greet.ts";', 'test("greets", () => expect(greet("Ada")).toBe("Hello, Ada!"));', ""].join("\n");
// Worker B's part: `sub` added to math.ts, and its test in a file of its own.
const SUB = "export const sub = (a: number, b: number) => a - b;\n";
const SUB_TEST = ['import { expect, test } from "bun:test";', 'import { sub } from "./math.ts";', 'test("subtracts", () => expect(sub(5, 3)).toBe(2));', ""].join("\n");
// Worker C's part, cut short: a note it wrote before it was cancelled.
const WIP = "# Parser\n\nHalf done: the tokenizer.\n";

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
  // Every record, the chief's with its accepts and discard and each worker's, passes the rebuild check (ADR-0013).
  box.cleanup();
});

function git(...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", box.work, ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const post = (path: string, body: unknown = {}) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function postOk(path: string, body: unknown = {}, status = 200): Promise<any> {
  const response = await post(path, body);
  const text = await response.text();
  if (response.status !== status) throw new Error(`${path}: ${response.status} ${text}`);
  return JSON.parse(text);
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
    /** The `n`th event (from 1) that fits, waiting for it. */
    async until(fits: (event: any) => boolean, n = 1, ms = 60_000): Promise<any> {
      for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(10)) {
        const found = events.filter(fits);
        if (found.length >= n) return found[n - 1];
      }
      throw new Error(`no such event; got ${JSON.stringify(events.map((e) => e.type))}`);
    },
  };
}

async function until(what: string, ok: () => boolean, ms = 60_000) {
  for (const deadline = Date.now() + ms; !ok(); await Bun.sleep(10)) if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
}

const recordOf = (id: string) => readEvents(join(box.home, "sessions", `${id}.jsonl`));
const bytes = (folder: string, path: string) => readFileSync(join(folder, path));
const startOf = (events: SessionEvent[]) => events.find((e) => e.type === "session_start")!;

test("three workers at once: two finish independent parts and are accepted into a verified combined state; the third is cancelled, keeps its work, and is discarded later", async () => {
  // A repository whose one check is a real `bun test` suite, read per test.
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ checks: [TESTS] }));
  writeFileSync(join(box.work, "math.ts"), MATH);
  writeFileSync(join(box.work, "math.test.ts"), MATH_TEST);
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  const head = git("rev-parse", "HEAD");

  fake.script(
    {
      chunks: [],
      toolUse: {
        id: "call_w",
        name: "delegate",
        input: {
          jobs: [
            { brief: "JOB-ALPHA: add greet.ts with greet(name) and its test.", access: "write", files: ["greet.ts", "greet.test.ts"] },
            { brief: "JOB-BRAVO: add sub(a, b) to math.ts and its test.", access: "write", files: ["math.ts", "sub.test.ts"] },
            { brief: "JOB-CHARLIE: write the parser, notes first.", access: "write", files: ["notes/parser.md"] },
          ],
        },
      },
    },
    { chunks: [], toolUse: { id: "a1", name: "write", input: { path: "greet.ts", content: GREET } }, match: "JOB-ALPHA" },
    { chunks: [], toolUse: { id: "a2", name: "write", input: { path: "greet.test.ts", content: GREET_TEST } }, match: "JOB-ALPHA" },
    { chunks: ["Added greet.ts and its test."], match: "JOB-ALPHA" },
    { chunks: [], toolUse: { id: "b1", name: "read", input: { path: "math.ts" } }, match: "JOB-BRAVO" },
    { chunks: [], toolUse: { id: "b2", name: "edit", input: { path: "math.ts", oldText: MATH, newText: MATH + SUB } }, match: "JOB-BRAVO" },
    { chunks: [], toolUse: { id: "b3", name: "write", input: { path: "sub.test.ts", content: SUB_TEST } }, match: "JOB-BRAVO" },
    { chunks: ["Added sub and its test."], match: "JOB-BRAVO" },
    { chunks: [], toolUse: { id: "c1", name: "write", input: { path: "notes/parser.md", content: WIP } }, match: "JOB-CHARLIE" },
    // Its second reply is held: it is still running when it is cancelled.
    { chunks: ["Now the ", "tokenizer"], match: "JOB-CHARLIE", holdLast: true },
    { chunks: ["Two finished; the parser was cancelled."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
  const id = (await postOk("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }, 201)).id as string;
  const events = await stream(id);
  await postOk(`/api/sessions/${id}/messages`, { text: "build greet, sub and the parser" }, 202);

  // ---------------------------------------------------------------- 1. three at once; two finish, one is cancelled

  // All three start, each in a worktree of its own from the chief's HEAD.
  const started = await Promise.all([1, 2, 3].map((job) => events.until((e) => e.type === "worker_started" && e.job === job)));
  expect(started.map((e) => [e.toolCallId, e.access, e.worktree.startHead])).toEqual([
    ["call_w", "write", head],
    ["call_w", "write", head],
    ["call_w", "write", head],
  ]);
  const [alpha, bravo, charlie] = started.map((e) => ({ id: e.workerId as string, worktree: e.worktree as { path: string; branch: string; startHead: string } }));
  expect(new Set(started.map((e) => e.worktree.path)).size).toBe(3);

  // A and B report; C is still working, its second request held, when it is cancelled.
  const endedA = await events.until((e) => e.type === "worker_ended" && e.workerId === alpha!.id);
  const endedB = await events.until((e) => e.type === "worker_ended" && e.workerId === bravo!.id);
  expect([endedA.outcome, endedB.outcome]).toEqual(["reported", "reported"]);
  await until("the third worker's second request", () => fake.requests.filter((r) => new TextDecoder().decode(r.bytes).includes("JOB-CHARLIE")).length >= 2);
  expect(events.events.some((e) => e.type === "worker_ended" && e.workerId === charlie!.id)).toBe(false);
  // While the call runs the Combined view says so.
  expect(await core.json(`/api/sessions/${id}/combined/call_w`)).toMatchObject({ pending: true, workers: [] });
  // A worker that is not running is not cancelled.
  expect((await post(`/api/sessions/${id}/workers/${alpha!.id}/cancel`)).status).toBe(404);
  expect(await postOk(`/api/sessions/${id}/workers/${charlie!.id}/cancel`)).toEqual({ workerId: charlie!.id, outcome: "cancelled" });
  expect(await events.until((e) => e.type === "worker_ended" && e.workerId === charlie!.id)).toMatchObject({ outcome: "cancelled" });
  await events.until((e) => e.type === "turn_ended");

  // The chief's folder is as it was: nothing reaches it until an accept.
  expect(git("status", "--porcelain")).toBe("");

  // Four records: the chief and its three workers, each linked to the call.
  const files = readdirSync(join(box.home, "sessions")).filter((f) => f.endsWith(".jsonl"));
  expect(files.length).toBe(4);
  for (const w of [alpha!, bravo!, charlie!]) {
    expect(recordOf(w.id).find((e) => e.type === "started_from")).toMatchObject({ kind: "brief", chief: id, toolCallId: "call_w", access: "write" });
    expect(startOf(recordOf(w.id)).worktree).toMatchObject({ path: w.worktree.path, branch: w.worktree.branch, startHead: head });
  }

  // The chief's result: one report per job, each what its worker's record says it reported.
  const chiefEvents = recordOf(id);
  const result = chiefEvents.find((e) => e.type === "tool_result" && (e.message as any).toolName === "delegate")!.message as any;
  const resultText = (result.content as any[]).map((c) => c.text).join("");
  const reportOf = (w: { id: string }) => String(recordOf(w.id).find((e) => e.type === "worker_report")!.text);
  for (const [n, w] of [alpha!, bravo!, charlie!].entries()) {
    expect(resultText).toContain(`## Job ${n + 1} of 3 (worker ${w.id}, anthropic/claude-sonnet-4-5)\n\n${reportOf(w)}`);
  }
  // A and B: their diffs, and checks that passed: the real suite, in their worktrees, with their new tests.
  expect(reportOf(alpha!)).toContain("Added greet.ts and its test.");
  expect(reportOf(alpha!)).toContain("+++ b/greet.ts");
  expect(reportOf(alpha!)).toContain("+++ b/greet.test.ts");
  expect(reportOf(bravo!)).toContain("+export const sub = (a: number, b: number) => a - b;");
  expect(reportOf(bravo!)).toContain("+++ b/sub.test.ts");
  for (const w of [alpha!, bravo!]) {
    expect(reportOf(w)).toContain("verified.");
    expect(reportOf(w)).not.toContain("not verified");
    const runs = recordOf(w.id).filter((e) => e.type === "check_run" && !e.baseline);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.at(-1)).toMatchObject({ name: "tests", exitCode: 0 });
    expect(recordOf(w.id).at(-1)).toMatchObject({ type: "session_end", reason: "reported" });
  }
  expect(result.details.workers.map((w: any) => [w.job, w.ok, w.cancelled ?? false])).toEqual([
    [1, true, false],
    [2, true, false],
    [3, false, true],
  ]);
  // C: cancelled, and nothing lost: what it had is in its report, its worktree holds it, its branch and record are kept.
  expect(reportOf(charlie!)).toContain("(Cancelled by the developer; this is what the worker had.)");
  expect(reportOf(charlie!)).toContain("+Half done: the tokenizer.");
  expect(recordOf(charlie!.id).find((e) => e.type === "worker_report")).toMatchObject({ cancelled: true });
  expect(recordOf(charlie!.id).at(-1)).toMatchObject({ type: "session_end", reason: "cancelled" });
  expect(readFileSync(join(charlie!.worktree.path, "notes", "parser.md"), "utf8")).toBe(WIP);
  expect(git("branch", "--list", charlie!.worktree.branch)).toContain(charlie!.worktree.branch);

  // ---------------------------------------------------------------- 2. the Combined view and the tree's cost

  expect(await core.json(`/api/sessions/${id}/combined`)).toEqual({ calls: [{ toolCallId: "call_w", workers: 3, writing: 3, reported: 2, title: expect.stringContaining("JOB-ALPHA:") }] });
  const view = await core.json(`/api/sessions/${id}/combined/call_w`);
  expect(view.pending).toBe(false);
  expect(view.workers.map((w: any) => [w.job, w.workerId, w.state, w.access, w.worktree.exists, w.files.map((f: any) => f.path)])).toEqual([
    [1, alpha!.id, "reported", "write", true, ["greet.test.ts", "greet.ts"]],
    [2, bravo!.id, "reported", "write", true, ["math.ts", "sub.test.ts"]],
    [3, charlie!.id, "cancelled", "write", true, ["notes/parser.md"]],
  ]);
  // Each file's diff as its text before and after; no conflicts between any of them.
  expect(view.conflicts).toEqual([]);
  expect(view.workers.flatMap((w: any) => w.files.map((f: any) => f.conflict))).toEqual([false, false, false, false, false]);
  expect(view.workers[0].files[1]).toEqual({ path: "greet.ts", before: null, after: GREET, conflict: false });
  expect(view.workers[1].files[0]).toEqual({ path: "math.ts", before: MATH, after: MATH + SUB, conflict: false });
  expect(view.workers[2].files[0]).toEqual({ path: "notes/parser.md", before: null, after: WIP, conflict: false });
  // Each finished worker's verdict: verified, on the real suite.
  for (const w of view.workers.slice(0, 2)) {
    expect(w.verdict).toMatchObject({ verified: true, whyNot: [] });
    expect(w.verdict.checks.map((c: any) => c.name)).toEqual(["tests"]);
  }

  // The tree: the chief and its three workers, each costed, and their total.
  const tree = await core.json(`/api/sessions/${id}/tree`);
  expect(tree.root).toBe(id);
  // Parallel worktree creation can finish out of job order. The tree follows
  // session_start time, breaking ties by job. The review above stays in job order.
  const chronological = [alpha!, bravo!, charlie!]
    .map((w, index) => ({ id: w.id, job: index + 1, time: recordOf(w.id).find((e) => e.type === "session_start")!.time }))
    .sort((a, b) => a.time.localeCompare(b.time) || a.job - b.job);
  expect(tree.sessions.map((s: any) => [s.session.id, s.depth, s.brief?.job])).toEqual([
    [id, 0, undefined],
    ...chronological.map((w) => [w.id, 1, w.job]),
  ]);
  // Each worker's cost in the Combined view is the tree's figure for it.
  for (const w of view.workers) {
    expect(w.cost).not.toBe("");
    expect(w.cost).toBe(tree.sessions.find((s: any) => s.session.id === w.workerId).total.costText);
  }
  expect(tree.unpriced).toEqual([]);
  expect(tree.totals.length).toBe(1);
  const total = tree.totals[0];
  expect(total).toMatchObject({ provider: "anthropic", notional: false, sessions: 4 });
  const sum = tree.sessions.reduce((n: number, s: any) => n + s.total.cost.amount, 0);
  expect(total.cost.amount).toBeGreaterThan(0);
  expect(total.cost.amount).toBeCloseTo(sum, 10);

  // ---------------------------------------------------------------- 3. accept both: the combined state, verified

  const checksBefore = events.events.filter((e) => e.type === "checks_ended").length;
  for (const [n, w] of [alpha!, bravo!].entries()) {
    const plan = await postOk(`/api/sessions/${id}/combined/call_w/accept/plan`, { workerId: w.id });
    expect(plan.files.map((f: any) => f.result)).toEqual(["applied", "applied"]);
    // Two rapid confirmations of one preview must produce only one record and one verification.
    const confirm = () => post(`/api/sessions/${id}/combined/call_w/accept`, { planToken: plan.planToken });
    const replies = await Promise.all([confirm(), confirm()]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const done = (await replies.find((reply) => reply.ok)!.json()) as any;
    expect(done).toMatchObject({ workerId: w.id, checks: "started" });
    expect(done.files.map((f: any) => f.result)).toEqual(["applied", "applied"]);
    // The chief's checks run on the combined state, told on its stream.
    const ended = await events.until((e) => e.type === "checks_ended", checksBefore + n + 1);
    expect(ended).toMatchObject({ verified: true });
    expect(events.events.filter(e => e.type === "verdict_changed")).toHaveLength(n + 1);
    expect(events.events.filter(e => e.type === "checks_ended")).toHaveLength(checksBefore + n + 1);
  }
  // The chief's folder holds both workers' changes, byte for byte.
  for (const [w, paths] of [
    [alpha!, ["greet.ts", "greet.test.ts"]],
    [bravo!, ["math.ts", "sub.test.ts"]],
  ] as const) {
    for (const path of paths) expect(bytes(box.work, path).equals(bytes(w.worktree.path, path))).toBe(true);
  }
  expect(readFileSync(join(box.work, "math.ts"), "utf8")).toBe(MATH + SUB);
  expect(bytes(box.work, "math.test.ts").equals(Buffer.from(MATH_TEST))).toBe(true);
  expect(existsSync(join(box.work, "notes"))).toBe(false);
  // The chief's verdict: the real suite, every test of both parts in it, passed on the combined state.
  expect(await core.json(`/api/sessions/${id}/verdict`)).toMatchObject({ verified: true, whyNot: [], changed: true });
  expect(recordOf(id).findLast((e) => e.type === "check_run")).toMatchObject({ name: "tests", exitCode: 0 });
  // In the chief's record: each accept's files, then worker_accepted, then the checks.
  const accepted = recordOf(id).filter((e) => ["file_changed", "worker_accepted", "check_run"].includes(e.type) && !e.baseline);
  expect(accepted.map((e) => [e.type, e.path ?? e.workerId ?? e.name, e.by])).toEqual([
    ["file_changed", "greet.test.ts", "worker"],
    ["file_changed", "greet.ts", "worker"],
    ["worker_accepted", alpha!.id, undefined],
    ["check_run", "tests", undefined],
    ["file_changed", "math.ts", "worker"],
    ["file_changed", "sub.test.ts", "worker"],
    ["worker_accepted", bravo!.id, undefined],
    ["check_run", "tests", undefined],
  ]);
  const after = await core.json(`/api/sessions/${id}/combined/call_w`);
  expect(after.workers.map((w: any) => w.accepted ?? null)).toEqual([{ applied: 2, conflict: 0, skipped: 0, changed: 0 }, { applied: 2, conflict: 0, skipped: 0, changed: 0 }, null]);

  // ---------------------------------------------------------------- 4. the cancelled worker, later: acceptable, then discarded

  const plan = await postOk(`/api/sessions/${id}/combined/call_w/accept/plan`, { workerId: charlie!.id });
  expect(plan.files.map((f: any) => [f.path, f.result])).toEqual([["notes/parser.md", "applied"]]);
  // Nothing is written by a plan.
  expect(existsSync(join(box.work, "notes"))).toBe(false);
  const route = `/api/sessions/${id}/combined/call_w`;
  const workerId = charlie!.id;
  const revision = after.workers.find((w: any) => w.workerId === workerId).revision;
  const note = join(charlie!.worktree.path, "notes/parser.md");
  const original = readFileSync(note);
  writeFileSync(note, "newer work");
  expect((await post(route + "/accept", { planToken: plan.planToken })).status).toBe(409);
  expect((await post(route + "/discard", { workerId, revision })).status).toBe(409);
  expect(readFileSync(note, "utf8")).toBe("newer work");
  expect(existsSync(join(box.work, "notes"))).toBe(false);
  writeFileSync(note, original);
  const second = await postOk(route + "/accept/plan", { workerId });
  expect((await post(route + "/discard", { workerId })).status).toBe(409);
  expect(await postOk(route + "/discard", { workerId, revision })).toEqual({ workerId: charlie!.id, removed: charlie!.worktree.path, branchRemoved: true });
  expect((await post(route + "/accept", { planToken: second.planToken })).status).toBe(409);
  expect(existsSync(charlie!.worktree.path)).toBe(false);
  expect(git("branch", "--list", charlie!.worktree.branch)).toBe("");
  expect(existsSync(join(box.work, "notes"))).toBe(false);
  // Its record is kept; the view says it is discarded.
  expect(recordOf(charlie!.id).at(-1)).toMatchObject({ type: "session_end", reason: "cancelled" });
  const last = await core.json(`/api/sessions/${id}/combined/call_w`);
  expect(last.workers[2]).toMatchObject({ workerId: charlie!.id, state: "cancelled", discarded: true, files: [], worktree: { exists: false } });
  expect(last.workers[2].note).toContain("Discarded");
  expect(recordOf(id).findLast((e) => e.type === "worker_discarded")).toMatchObject({ toolCallId: "call_w", workerId: charlie!.id, job: 3, branchRemoved: true });
  // The accepted workers' worktrees are still there; the chief's folder has exactly their changes.
  expect(existsSync(alpha!.worktree.path) && existsSync(bravo!.worktree.path)).toBe(true);
  expect(git("status", "--porcelain", "--untracked-files=all").split("\n").map((l) => l.trim()).sort()).toEqual(["?? greet.test.ts", "?? greet.ts", "?? sub.test.ts", "M math.ts"]);

  // ---------------------------------------------------------------- 5. end; every record is checked at cleanup

  await postOk(`/api/sessions/${id}/end`);
  await events.until((e) => e.type === "session_ended");
}, 180_000);
