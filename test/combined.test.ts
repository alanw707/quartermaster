import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CheckpointStore } from "../src/checkpoints/store.ts";
import { changesOf, planRestore, applyRestore, readIn } from "../src/checkpoints/restore.ts";
import { setCredential } from "../src/credentials.ts";
import { loadExtensions } from "../src/extensions.ts";
import { connect } from "../src/gateway.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { Session } from "../src/runner.ts";
import { combinedView, delegateWorkers } from "../src/serve/combined-api.ts";
import { loadSettings } from "../src/settings.ts";
import { acceptWorker, changedSpans, conflictsBetween, planAccept, spansOverlap, workerFiles } from "../src/workers/combined.ts";
import { removeWorktree } from "../src/workspace.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// The Combined view and accepting (milestone ten, ticket 06): conflicts between workers, Accept by milestone eight's
// patching (a conflict writes nothing for its file), Discard, the chief's checks after an accept. A real git
// repository; the fake provider.

let fake: FakeProvider;
let root: string;
let work: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };
const sessionsDir = () => join(root, "home", "sessions");
const recordFiles = () => (existsSync(sessionsDir()) ? readdirSync(sessionsDir()).filter((f) => f.endsWith(".jsonl")).map((f) => join(sessionsDir(), f)) : []);

function git(...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", work, ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-combined-"));
  work = join(root, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(join(root, "home"), { recursive: true });
  process.env.QM_HOME = join(root, "home");
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(work, "app.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
  git("add", ".");
  git("commit", "-q", "-m", "start");
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  for (const [key, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.base], ["QM_AGENTS_HOME", saved.agents]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    // Every record, the chief's with its accepts and each worker's, passes the rebuild check (ADR-0013).
    checkRecords(recordFiles());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a worker claim excludes another process across awaits and releases after a failed review", async () => {
  const { withWorkerClaim } = await import("../src/workers/review.ts");
  const id = newSessionId();
  await expect(withWorkerClaim(id, async () => {
    await Bun.sleep(1);
    const child = Bun.spawnSync([process.execPath, "-e", `
      import { withWorkerClaim, WorkerBusy } from './src/workers/review.ts';
      try { await withWorkerClaim('${id}', async () => {}); process.exit(1); }
      catch (error) { if (!(error instanceof WorkerBusy)) throw error; }
    `], { env: { ...process.env } });
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    throw new Error("review cancelled");
  })).rejects.toThrow("review cancelled");
  expect(await withWorkerClaim(id, async () => true)).toBe(true);
});

async function chief() {
  const sessionId = newSessionId();
  const settings = loadSettings(work);
  return new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    settings,
    onEvent: () => {},
    extensions: await loadExtensions({ cwd: work, settings, model: "claude-sonnet-4-5", sessionId }),
    permissionLevel: "yolo",
  });
}

/** Two writing workers: job 1 edits `one` and writes a.txt, job 2 edits `seven` (or `two2`, given) and writes b.txt. */
function twoJobs(second: { oldText: string; newText: string } = { oldText: "seven", newText: "SEVEN" }) {
  fake.script(
    { chunks: [], toolUse: { id: "call_c", name: "delegate", input: { jobs: [{ brief: "JOB-C1: edit one.", access: "write" }, { brief: "JOB-C2: edit another line.", access: "write" }] } } },
    { chunks: [], toolUse: { id: "c1a", name: "read", input: { path: "app.txt" } }, match: "JOB-C1" },
    { chunks: [], toolUse: { id: "c2a", name: "read", input: { path: "app.txt" } }, match: "JOB-C2" },
    { chunks: [], toolUse: { id: "c1b", name: "edit", input: { path: "app.txt", oldText: "one", newText: "ONE" } }, match: "JOB-C1" },
    { chunks: [], toolUse: { id: "c2b", name: "edit", input: { path: "app.txt", ...second } }, match: "JOB-C2" },
    { chunks: [], toolUse: { id: "c1c", name: "write", input: { path: "a.txt", content: "from one\n" } }, match: "JOB-C1" },
    { chunks: [], toolUse: { id: "c2c", name: "write", input: { path: "b.txt", content: "from two\n" } }, match: "JOB-C2" },
    { chunks: ["Done one."], match: "JOB-C1" },
    { chunks: ["Done two."], match: "JOB-C2" },
    { chunks: ["Both reported."] },
  );
}

const workersOf = (s: Session) => delegateWorkers(readEvents(s.record.path), "call_c")!.sort((a, b) => a.job - b.job) as any[];
test("a reviewer uses the author's files but the chief's instructions", async () => {
  twoJobs();
  const s = await chief();
  try {
    await s.turn("split it");
    const [w] = workersOf(s);
    await (await import("./worker-review-case.ts")).reviewCase(s, fake, w.sessionId, w.worktree.path);
  } finally { s.end("user_exit"); }
}, 60000);

const chiefStore = () => CheckpointStore.forFolder(work);
const target = (s: Session, runChecks?: () => any) => ({
  cwd: work,
  store: chiefStore(),
  record: (make: () => readonly { type: string; fields: Record<string, unknown> }[]) => {
    for (const { type, fields } of make()) s.record.append(type, fields);
  },
  ...(runChecks ? { runChecks } : {}),
});
const of = (types: string[]) => (events: SessionEvent[]) => events.filter((e) => types.includes(e.type));

test("pure: conflicts between workers are the same file's overlapping hunks; other cases are told apart", () => {
  const base = "a\nb\nc\nd\ne\n";
  expect(changedSpans(base, "a\nB\nc\nd\ne\n")).toEqual([{ start: 1, end: 2 }]);
  expect(changedSpans(base, "a\nb\nX\nc\nd\ne\n")).toEqual([{ start: 2, end: 2 }]);
  expect(spansOverlap({ start: 1, end: 2 }, { start: 2, end: 3 })).toBe(false);
  expect(spansOverlap({ start: 1, end: 3 }, { start: 2, end: 3 })).toBe(true);
  // An insertion at the edge of, or inside, another's change touches it.
  expect(spansOverlap({ start: 2, end: 2 }, { start: 1, end: 2 })).toBe(true);
  expect(spansOverlap({ start: 4, end: 4 }, { start: 1, end: 2 })).toBe(false);

  const w = (workerId: string, theirs: string | null, path = "f.txt", from: string | null = base) => ({ workerId, files: [{ path, base: from, theirs }] });
  // Different lines of one file: no conflict.
  expect(conflictsBetween([w("A", "a\nB\nc\nd\ne\n"), w("B", "a\nb\nc\nd\nE\n")])).toEqual([]);
  // The same line: a conflict, with the lines.
  expect(conflictsBetween([w("A", "a\nB\nc\nd\ne\n"), w("B", "a\nbee\nc\nd\ne\n")])).toEqual([
    { path: "f.txt", workers: ["A", "B"], reason: "both changed the same lines", lines: [{ a: [2, 2], b: [2, 2] }] },
  ]);
  // The same result is no conflict; other files are not compared.
  expect(conflictsBetween([w("A", "same\n"), w("B", "same\n"), w("C", "x\n", "g.txt")])).toEqual([]);
  expect(conflictsBetween([w("A", "new\n", "n.txt", null), w("B", "other\n", "n.txt", null)])[0]!.reason).toBe("both created it");
  expect(conflictsBetween([w("A", null), w("B", "a\nB\nc\nd\ne\n")])[0]!.reason).toBe("one deleted it, the other changed it");
  expect(conflictsBetween([{ workerId: "A", files: [{ path: "i.png", base: "1", theirs: "2", binary: true }] }, { workerId: "B", files: [{ path: "I.png", base: "1", theirs: "3", binary: true }] }]).length).toBe(
    process.platform === "win32" ? 1 : 0,
  );
  // Three workers: each pair.
  expect(conflictsBetween([w("A", "a\nB\nc\nd\ne\n"), w("B", "a\nbee\nc\nd\ne\n"), w("C", "a\nbb\nc\nd\ne\n")]).map((c) => c.workers)).toEqual([
    ["A", "B"],
    ["A", "C"],
    ["B", "C"],
  ]);
});

describe("accepting two nonconflicting workers", () => {
  let s: Session;

  beforeEach(async () => {
    mkdirSync(join(work, ".quartermaster"), { recursive: true });
    writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: { list: [{ name: "typecheck", command: "Write-Output 'no errors'; exit 0" }] } }));
    twoJobs();
    s = await chief();
    expect(await s.turn("split it")).toBe(true);
  });

  test("patches both into the chief's folder, records them restorable, and runs the chief's checks after", async () => {
    const [one, two] = workersOf(s);

    // The worktrees are finished and independent. Plan each accept against the chief only when it is its turn.
    const [view, firstFiles, secondFiles] = await Promise.all([
      combinedView(readEvents(s.record.path), "call_c"),
      workerFiles(one.worktree.path, one.worktree.startHead),
      workerFiles(two.worktree.path, two.worktree.startHead),
    ]);
    expect(view.pending).toBe(false);
    expect(view.conflicts).toEqual([]);
    expect(view.workers.map((w) => [w.job, w.state, w.files.map((f) => f.path)])).toEqual([
      [1, "reported", ["a.txt", "app.txt"]],
      [2, "reported", ["app.txt", "b.txt"]],
    ]);
    expect(view.workers[0]!.files[1]).toMatchObject({ before: "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n", after: "ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n", conflict: false });
    expect(view.workers[0]!.cost).not.toBe("");

    // Worker 1: the chief's files are as at the start, so they take its whole.
    const plan1 = planAccept(firstFiles, work);
    expect(plan1.files.map((f) => [f.path, f.result])).toEqual([
      ["a.txt", "applied"],
      ["app.txt", "applied"],
    ]);
    // Nothing is written by a plan.
    expect(existsSync(join(work, "a.txt"))).toBe(false);
    let checksRan = 0;
    const done1 = await acceptWorker(plan1, { workerId: one.sessionId, job: 1, toolCallId: "call_c" }, target(s, () => (checksRan++, s.runChecks())));
    expect(done1.files.map((f) => f.result)).toEqual(["applied", "applied"]);
    expect(done1.checks).toBe("ran");
    expect(done1.verdict!.verified).toBe(true);
    expect(checksRan).toBe(1);

    // Worker 2: its hunk is patched into the chief's file around worker 1's.
    const plan2 = planAccept(secondFiles, work);
    const done2 = await acceptWorker(plan2, { workerId: two.sessionId, job: 2, toolCallId: "call_c" }, target(s, () => s.runChecks()));
    expect(done2.files.map((f) => [f.path, f.result])).toEqual([
      ["app.txt", "applied"],
      ["b.txt", "applied"],
    ]);
    expect(readFileSync(join(work, "app.txt"), "utf8")).toBe("ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\neight\n");
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("from one\n");
    expect(readFileSync(join(work, "b.txt"), "utf8")).toBe("from two\n");

    // Recorded in the chief's record: each file as file_changed by "worker", then worker_accepted; the checks after each.
    const events = readEvents(s.record.path);
    const after = events.slice(events.findIndex((e) => e.type === "file_changed"));
    expect(of(["file_changed", "worker_accepted", "check_run"])(after).map((e) => [e.type, e.path ?? e.workerId ?? e.name, e.by])).toEqual([
      ["file_changed", "a.txt", "worker"],
      ["file_changed", "app.txt", "worker"],
      ["worker_accepted", one.sessionId, undefined],
      ["check_run", "typecheck", undefined],
      ["file_changed", "app.txt", "worker"],
      ["file_changed", "b.txt", "worker"],
      ["worker_accepted", two.sessionId, undefined],
      ["check_run", "typecheck", undefined],
    ]);
    expect(events.find((e) => e.type === "worker_accepted")).toMatchObject({ toolCallId: "call_c", job: 1, files: [{ path: "a.txt", result: "applied", before: null }, { path: "app.txt", result: "applied" }] });

    // Restorable as any change: undoing worker 2's accept leaves worker 1's.
    const changes = changesOf(events, { toolCallIds: [`accept-${two.sessionId}`] });
    const store = chiefStore();
    const restored = applyRestore(planRestore(changes, readIn(work), (sha) => store.get(sha)), work, store);
    expect(restored.map((f) => f.result)).toEqual(["applied", "applied"]);
    expect(readFileSync(join(work, "app.txt"), "utf8")).toBe("ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
    expect(existsSync(join(work, "b.txt"))).toBe(false);
    s.end("user_exit");
  });
});

test("conflicts: two workers changing the same lines are highlighted; an accept onto a chief's file changed in the same lines writes nothing for that file", async () => {
  twoJobs({ oldText: "one", newText: "uno" });
  const s = await chief();
  expect(await s.turn("split it")).toBe(true);
  s.end("user_exit");
  const [one, two] = workersOf(s);

  const view = await combinedView(readEvents(s.record.path), "call_c");
  expect(view.conflicts).toEqual([{ path: "app.txt", workers: [one.sessionId, two.sessionId], reason: "both changed the same lines", lines: [{ a: [1, 1], b: [1, 1] }] }]);
  expect(view.workers.map((w) => w.files.map((f) => [f.path, f.conflict]))).toEqual([
    [
      ["a.txt", false],
      ["app.txt", true],
    ],
    [
      ["app.txt", true],
      ["b.txt", false],
    ],
  ]);

  // Worker 1 is accepted; worker 2's change to the same line no longer applies: app.txt is left as it is, b.txt is written.
  const session = { cwd: work, store: chiefStore(), record: async (make: () => readonly { type: string; fields: Record<string, unknown> }[]) => {
    const { appendAllToIdleRecord } = await import("../src/record.ts");
    await appendAllToIdleRecord(s.record.path, make);
  } };
  await acceptWorker(planAccept(await workerFiles(one.worktree.path, one.worktree.startHead), work), { workerId: one.sessionId, job: 1, toolCallId: "call_c" }, session);
  const plan2 = planAccept(await workerFiles(two.worktree.path, two.worktree.startHead), work);
  const conflict = plan2.files.find((f) => f.path === "app.txt")!;
  expect(conflict.result).toBe("conflict");
  if (conflict.result === "conflict") {
    // Shown as the worker made it: its line in, the base's out; and the chief's line there now.
    expect(conflict.conflicts[0]!.changeDid).toContain("-one\n+uno");
    expect(conflict.conflicts[0]!.fileNow).toContain("ONE");
  }
  const done = await acceptWorker(plan2, { workerId: two.sessionId, job: 2, toolCallId: "call_c" }, session);
  expect(done.files.map((f) => [f.path, f.result])).toEqual([
    ["app.txt", "conflict"],
    ["b.txt", "applied"],
  ]);
  expect(done.checks).toBe("not run");
  expect(readFileSync(join(work, "app.txt"), "utf8")).toBe("ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
  expect(readFileSync(join(work, "b.txt"), "utf8")).toBe("from two\n");
  const events = readEvents(s.record.path);
  // No file_changed for the conflicting file; the accept says it stopped there.
  expect(events.filter((e) => e.type === "file_changed" && e.worker === two.sessionId).map((e) => e.path)).toEqual(["b.txt"]);
  expect((events.findLast((e) => e.type === "worker_accepted")!.files as any[]).map((f) => f.result)).toEqual(["conflict", "applied"]);
  // The view counts it.
  const later = await combinedView(events, "call_c");
  expect(later.workers[1]!.accepted).toEqual({ applied: 1, conflict: 1, skipped: 0, changed: 0 });
});

test("discard removes the worker's worktree and its branch, changes and all", async () => {
  twoJobs();
  const s = await chief();
  expect(await s.turn("split it")).toBe(true);
  s.end("user_exit");
  const [one] = workersOf(s);
  expect(git("branch", "--list", one.worktree.branch)).not.toBe("");
  const removed = await removeWorktree(one.worktree.path, one.worktree.branch, { force: true });
  expect(removed.branchRemoved).toBe(true);
  expect(existsSync(one.worktree.path)).toBe(false);
  expect(git("branch", "--list", one.worktree.branch)).toBe("");
  // The view says it is gone, and compares only the workers still there.
  const view = await combinedView(readEvents(s.record.path), "call_c");
  expect(view.workers[0]!.worktree!.exists).toBe(false);
  expect(view.workers[0]!.files).toEqual([]);
  expect(view.conflicts).toEqual([]);
});

test("worker acceptance leaves an ambiguous duplicate alone and accepts a unique shifted block", () => {
  const path = "app.txt";
  const block = (name: string) => "a\nb\nc\n" + name + "\nd\ne\nf\n";
  const plan = (base: string, theirs: string, current: string) => {
    writeFileSync(join(work, path), current);
    return planAccept([{ path, base: Buffer.from(base), theirs: Buffer.from(theirs) }], work).files[0];
  };
  expect(plan(block("base").repeat(2), block("worker") + block("base"), block("developer") + block("base"))?.result).toBe("conflict");
  expect(plan(block("base"), block("worker"), "preface\n" + block("base"))).toMatchObject({
    result: "applied", content: "preface\n" + block("worker"),
  });
});

test("accept respects the chief checkout's line endings, and still rejects an overlapping edit", () => {
  for (const [chief, worker] of [["\n", "\r\n"], ["\r\n", "\n"]] as const) {
    const path = "app.txt";
    const files = [{ path, base: Buffer.from("one" + worker), theirs: Buffer.from("changed\n") }];
    writeFileSync(join(work, path), "one" + chief);
    expect(planAccept(files, work).files[0]).toMatchObject({ result: "applied", content: "changed" + chief });
    writeFileSync(join(work, path), "developer edit" + chief);
    expect(planAccept(files, work).files[0]!.result).toBe("conflict");
  }
});

test("a job that never got a session still appears with its failure reason", async () => {
  const workers = [{ job: 1, provider: "test", model: "small", ok: false, problem: "Could not start" }];
  const event: SessionEvent = { seq: 1, time: new Date().toISOString(), type: "tool_result", message: { toolName: "delegate", toolCallId: "call_failed", details: { workers } } };
  expect(await combinedView([event], "call_failed")).toMatchObject({
    pending: false, workers: [], unstarted: [{ job: 1, problem: "Could not start" }],
  });
});

test("worker files keep the right base for staged additions, recreated deletions and loose files", async () => {
  const head = git("rev-parse", "HEAD");
  const original = readFileSync(join(work, "app.txt"), "utf8");
  git("rm", "app.txt");
  writeFileSync(join(work, "app.txt"), "recreated");
  writeFileSync(join(work, "empty file.txt"), "");
  git("add", "empty file.txt");
  for (let n = 0; n < 6; n++) writeFileSync(join(work, n + ".txt"), String(n));
  const text = (value: Uint8Array | null) => value && Buffer.from(value).toString();
  const changes = (await workerFiles(work, head)).map((f) => [f.path, text(f.base), text(f.theirs)]);
  expect(changes).toEqual([
    ...Array.from({ length: 6 }, (_, i) => [i + ".txt", null, String(i)]),
    ["app.txt", original, "recreated"],
    ["empty file.txt", null, ""],
  ]);
});
