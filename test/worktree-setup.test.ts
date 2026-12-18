import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { loadExtensions } from "../src/extensions.ts";
import { connect } from "../src/gateway.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { Session } from "../src/runner.ts";
import { loadSettings } from "../src/settings.ts";
import { createWorktree, removeWorktree, shortIdOf } from "../src/workspace.ts";
import { setupFailureText, setupWords } from "../src/worktree-setup.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// A new worktree's setup (`worktrees.setup`): run before a writing worker's baseline (and a `workIn` session's),
// recorded as `worktree_setup`; when it fails, no baseline runs and the model and the chief are told.
// A real git repository; the fake provider. `deps/` stands for `node_modules`: ignored, so a new worktree lacks it.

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

/** The check that needs the setup: it passes only once `deps/ready.txt` is there. */
const NEEDS_DEPS = "if (Test-Path deps/ready.txt) { exit 0 } else { Write-Output 'deps missing'; exit 1 }";
const INSTALL = "New-Item -ItemType Directory -Force deps | Out-Null; Set-Content deps/ready.txt ok";

/** The project's config, committed, so a worktree made from HEAD has it too. */
function project(worktrees?: { setup: string }) {
  mkdirSync(join(work, ".quartermaster"), { recursive: true });
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: [{ name: "deps", command: NEEDS_DEPS }], ...(worktrees ? { worktrees } : {}) }));
  git("add", ".");
  git("commit", "-q", "-m", "config");
}

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-worktree-setup-"));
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
  writeFileSync(join(work, ".gitignore"), "deps/\n");
  writeFileSync(join(work, "app.txt"), "one\n");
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
    checkRecords(recordFiles());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function session(cwd: string, extra: Partial<ConstructorParameters<typeof Session>[0]> = {}) {
  const events: RunnerEvent[] = [];
  const sessionId = newSessionId();
  const settings = loadSettings(cwd);
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd,
    settings,
    onEvent: (event) => events.push(event),
    extensions: await loadExtensions({ cwd, settings, model: "claude-sonnet-4-5", sessionId }),
    permissionLevel: "yolo",
    ...extra,
  });
  return { s, events };
}

/** Delegate one writing job, and return the worker's record and the chief's result. */
async function delegateOne() {
  fake.script(
    { chunks: [], toolUse: { id: "call_ws", name: "delegate", input: { jobs: [{ brief: "JOB-SETUP: look around.", access: "write" }] } } },
    { chunks: ["Looked around."], match: "JOB-SETUP" },
    { chunks: ["Thanks."] },
  );
  const { s, events } = await session(work);
  expect(await s.turn("delegate it")).toBe(true);
  s.end("user_exit");
  const worker = recordFiles().map(readEvents).find((e) => e.find((x) => x.type === "started_from")?.kind === "brief")!;
  const result = events.find((e) => e.type === "tool_result" && e.name === "delegate") as Extract<RunnerEvent, { type: "tool_result" }>;
  return { worker, result };
}

const kinds = (events: SessionEvent[]) => events.filter((e) => e.type === "worktree_setup" || e.type === "check_run" || e.type === "user_message");
const firstText = (events: SessionEvent[]) => ((events.find((e) => e.type === "user_message")!.message as any).content[0].text) as string;

test("a writing worker's worktree is set up before its baseline, which then passes; both recorded in order", async () => {
  project({ setup: INSTALL });
  const { worker, result } = await delegateOne();

  const [setup, baseline] = kinds(worker);
  expect(setup).toMatchObject({ type: "worktree_setup", command: INSTALL, timeoutSeconds: 600, exitCode: 0, ok: true, permission: { decision: "allowed" } });
  expect(typeof setup!.outputRef).toBe("string");
  expect(baseline).toMatchObject({ type: "check_run", name: "deps", baseline: true, exitCode: 0 });
  // The settings it ran under are in the worker's session_start (ADR-0003).
  expect((worker.find((e) => e.type === "session_start")!.settings as any).worktrees).toEqual({ setup: INSTALL, setupTimeoutSeconds: 600 });
  // Nothing about it is told the model, and the chief's report has no setup line.
  expect(firstText(worker)).not.toContain("worktrees.setup");
  expect(result.text).not.toContain("worktree's setup");
  expect(result.text).toContain("all 1 pass; verified.");
});

test("a setup that fails is recorded, no baseline runs, and the model and the chief's report say so", async () => {
  project({ setup: "Write-Output 'lockfile is out of date'; exit 3" });
  const { worker, result } = await delegateOne();

  const setup = worker.find((e) => e.type === "worktree_setup")!;
  expect(setup).toMatchObject({ exitCode: 3, ok: false });
  expect(setup.tail).toContain("lockfile is out of date");
  // No baseline: its failure would be the setup's, not the code's.
  expect(worker.filter((e) => e.type === "check_run" && e.baseline === true)).toEqual([]);
  // The model is told first, before its brief.
  const notice = worker.find((e) => e.type === "user_message" && e.notice === "setup")!;
  expect(notice).toMatchObject({ by: "quartermaster" });
  expect(firstText(worker)).toContain("No baseline was run");
  // The chief's report says it beside the checks.
  expect(result.text).toContain("### Checks\n\nThe worktree's setup `Write-Output 'lockfile is out of date'; exit 3` (worktrees.setup) failed, exit 3");
  expect(result.text).toContain("lockfile is out of date");
});

test("with no setup configured nothing runs before the baseline, which fails for the missing dependencies", async () => {
  project();
  const { worker, result } = await delegateOne();

  expect(worker.find((e) => e.type === "worktree_setup")).toBeUndefined();
  expect(kinds(worker)[0]).toMatchObject({ type: "check_run", name: "deps", baseline: true, exitCode: 1 });
  expect(result.text).not.toContain("worktree's setup");
});

test("a session started to work in a new worktree (workIn) is set up before its baseline too; one in its own folder is not", async () => {
  project({ setup: INSTALL });
  fake.script({ chunks: ["Hello."] }, { chunks: ["Hello."] });
  const sessionId = newSessionId();
  const worktree = await createWorktree(work, shortIdOf(sessionId));
  try {
    const inWorktree = await session(worktree.path, { worktree });
    await inWorktree.s.turn("hi");
    inWorktree.s.end("user_exit");
    expect(inWorktree.events.find((e) => e.type === "worktree_setup")).toMatchObject({ ok: true });
    expect(inWorktree.s.worktreeSetup).toMatchObject({ command: INSTALL, ok: true });
    const [setup, baseline] = kinds(readEvents(inWorktree.s.record.path));
    expect(setup).toMatchObject({ type: "worktree_setup", ok: true });
    expect(baseline).toMatchObject({ type: "check_run", baseline: true, exitCode: 0 });

    // The developer's own folder is never set up: only a worktree Quartermaster made.
    const own = await session(work);
    await own.s.turn("hi");
    own.s.end("user_exit");
    expect(readEvents(own.s.record.path).find((e) => e.type === "worktree_setup")).toBeUndefined();
  } finally {
    await removeWorktree(worktree.path, worktree.branch, { force: true });
  }
});

test("the setup's words: one line, and what the model is told only when it failed", () => {
  const permission = { decision: "allowed" as const, by: "level" as const, how: "rule" as const };
  const passed = { command: "bun install", timeoutSeconds: 600, exitCode: 0, durationMs: 4200, ok: true, permission } as const;
  expect(setupWords(passed)).toBe("worktree setup bun install: passed (4.2s)");
  expect(setupFailureText(passed)).toBeUndefined();
  const timedOut = { command: "bun install", timeoutSeconds: 1, timedOut: true, durationMs: 1000, ok: false, permission } as const;
  expect(setupWords(timedOut)).toBe("worktree setup bun install: timed out after 1.0s; no baseline was run");
  const denied = { command: "bun install", timeoutSeconds: 600, skipped: "denied", durationMs: 0, ok: false, permission: { ...permission, decision: "denied" as const } } as const;
  expect(setupFailureText(denied)).toStartWith("The worktree's setup `bun install` (worktrees.setup) not run (denied). No baseline was run");
});
