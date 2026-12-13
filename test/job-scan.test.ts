import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { connect } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { CheckpointStore, sha256 } from "../src/checkpoints/store.ts";
import { gitRepo } from "../src/checkpoints/git.ts";
import { ShellScan } from "../src/checkpoints/shell-scan.ts";
import { applyRestore, AT_SESSION_END, changesOf, planRestore, readIn } from "../src/checkpoints/restore.ts";
import type { UndescribedTool } from "../src/tools/context.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// The files a background job (milestone seven) writes after its shell call returned: found by the scan
// of the `job` call that observes them, or of a later shell call, or of the session's end (ADR-0021).

let root: string;
let work: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-job-scan-"));
  work = join(root, "work");
  mkdirSync(work);
  process.env.QM_HOME = join(root, "home");
});

afterEach(() => {
  process.env.QM_HOME = saved.home;
  if (saved.home === undefined) delete process.env.QM_HOME;
  rmSync(root, { recursive: true, force: true });
});

function gitIn(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

/** A repository in `work` with `a.txt` committed. */
function repository(): void {
  gitIn(work, "init", "-q", "-b", "main");
  gitIn(work, "config", "core.autocrlf", "false");
  writeFileSync(join(work, "a.txt"), "a\n");
  gitIn(work, "add", ".");
  gitIn(work, "commit", "-q", "-m", "first");
}

async function until(condition: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (condition()) return true;
    await Bun.sleep(100);
  }
  return condition();
}

// --- ShellScan with stand-in tools ---

type Details = Record<string, unknown>;
/** A stand-in tool named `name` that runs `run` and returns `details`. */
const fake = (name: string, run: () => void, details: Details): UndescribedTool<any> => ({
  name,
  label: name,
  parameters: {} as any,
  async execute() {
    run();
    return { content: [{ type: "text", text: "ok" }], details };
  },
});

const scanOf = () => {
  const repo = gitRepo(work)!;
  return new ShellScan(work, repo, CheckpointStore.forFolder(work, repo.main));
};
const write = (path: string, text: string) => () => writeFileSync(join(work, path), text);
const changed = (result: any) => (result.details.changes ?? []).map((c: any) => [c.path, c.by]);

test("while a job runs, what it wrote between calls is reported by the next call, by job; once it has ended, nothing is", async () => {
  repository();
  const scan = scanOf();
  const started = await scan.wrap(fake("shell", write("s1.txt", "1"), { job: 1 })).execute("s1", {}, undefined);
  // The shell call's own change, and its `job` passed through.
  expect(started.details).toMatchObject({ job: 1 });
  expect(changed(started)).toEqual([["s1.txt", "shell"]]);

  write("x.txt", "x")();
  const polled = await scan.wrap(fake("job", () => {}, { job: 1, running: true })).execute("j1", {}, undefined);
  expect(changed(polled)).toEqual([["x.txt", "job"]]);

  // A shell call meanwhile: the job's change since the last scan first, then its own.
  write("y.txt", "y")();
  const other = await scan.wrap(fake("shell", write("z.txt", "z"), { exitCode: 0 })).execute("s2", {}, undefined);
  expect(changed(other)).toEqual([["y.txt", "job"], ["z.txt", "shell"]]);

  write("w.txt", "w")();
  const ended = await scan.wrap(fake("job", () => {}, { job: 1, running: false, exitCode: 0 })).execute("j2", {}, undefined);
  expect(changed(ended)).toEqual([["w.txt", "job"]]);

  // No job runs: an edit between calls is no one's, and the end finds nothing.
  write("v.txt", "v")();
  const after = await scan.wrap(fake("shell", () => {}, { exitCode: 0 })).execute("s3", {}, undefined);
  expect(changed(after)).toEqual([]);
  write("u.txt", "u")();
  expect(scan.finish()).toEqual([]);
});

test("finish: what a job still running wrote since the last scan, by job, once", async () => {
  repository();
  const scan = scanOf();
  await scan.wrap(fake("shell", () => {}, { job: 1 })).execute("s1", {}, undefined);
  write("a.txt", "A")();
  expect(scan.finish()).toEqual([{ path: "a.txt", before: sha256("a\n"), after: sha256("A"), by: "job", stored: true }]);
  expect(scan.finish()).toEqual([]);
});

test("other tools are not wrapped", () => {
  repository();
  const tool = fake("read", () => {}, {});
  expect(scanOf().wrap(tool)).toBe(tool);
});

// --- Through the runner, over the fake provider, with real jobs ---

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const fileChanges = (events: SessionEvent[]) => events.filter((e) => e.type === "file_changed").map(({ seq: _s, time: _t, ...rest }) => rest);

/** A session over the fake provider: one turn of `script`, then `beforeEnd`, then its end. */
async function runSession(script: unknown[], beforeEnd: () => Promise<void> = async () => {}) {
  const provider = startFakeProvider();
  process.env.QM_ANTHROPIC_BASE_URL = provider.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  try {
    provider.script(...(script as any));
    const s = new Session({
      connection: await connect("anthropic", "claude-sonnet-4-5"),
      cwd: work,
      permissionLevel: "yolo",
      onEvent: () => {},
      extensions: noExtensions(newSessionId()),
    });
    expect(await s.turn("go")).toBe(true);
    await beforeEnd();
    s.end("user_exit");
    return readEvents(s.record.path);
  } finally {
    await provider.stop();
    process.env.QM_ANTHROPIC_BASE_URL = saved.base;
    if (saved.base === undefined) delete process.env.QM_ANTHROPIC_BASE_URL;
    const dir = join(root, "home", "sessions");
    checkRecords(existsSync(dir) ? readdirSync(dir).map((f) => join(dir, f)) : []);
  }
}

test("a job's later write is recorded by the job call that observes it, before its tool_result, contents stored", async () => {
  repository();
  const events = await runSession([
    call("sh1", "shell", { command: "Start-Sleep 3; Set-Content -NoNewline -Path a.txt -Value 'by job'; Set-Content -NoNewline -Path made.txt -Value 'M'", timeout: 1 }),
    call("j1", "job", { id: 1, wait: 60 }),
    { chunks: ["Done."] },
  ]);
  expect(readFileSync(join(work, "made.txt"), "utf8")).toBe("M");
  const shellResult = events.find((e) => e.type === "tool_result" && (e.message as any).toolCallId === "sh1")!.message as any;
  expect(shellResult.details.job).toBe(1);
  expect(fileChanges(events)).toEqual([
    { type: "file_changed", logicalTurn: 1, toolCallId: "j1", path: "a.txt", before: sha256("a\n"), after: sha256("by job"), by: "job", stored: true },
    { type: "file_changed", logicalTurn: 1, toolCallId: "j1", path: "made.txt", before: null, after: sha256("M"), by: "job", stored: true },
  ]);
  const last = events.findLastIndex((e) => e.type === "file_changed");
  expect(events[last + 1]!.type).toBe("tool_result");
  expect((events[last + 1]!.message as any).toolCallId).toBe("j1");
  const store = CheckpointStore.forFolder(work, gitRepo(work)!.main);
  for (const text of ["a\n", "by job", "M"]) expect(store.get(sha256(text))?.toString()).toBe(text);
}, 90_000);

test("a job still running at the session's end: its write is recorded at the end, in the turn that started it, and restoring that turn undoes it", async () => {
  repository();
  const events = await runSession(
    [
      call("sh1", "shell", { command: "Start-Sleep 2; Set-Content -NoNewline -Path late.txt -Value 'L'; Set-Content -NoNewline -Path a.txt -Value 'A'; Start-Sleep 120", timeout: 1 }),
      { chunks: ["It runs on."] },
    ],
    async () => {
      expect(await until(() => existsSync(join(work, "a.txt")) && readFileSync(join(work, "a.txt"), "utf8") === "A", 30_000)).toBe(true);
    },
  );
  expect(fileChanges(events)).toEqual([
    { type: "file_changed", path: "a.txt", before: sha256("a\n"), after: sha256("A"), by: "job", stored: true },
    { type: "file_changed", path: "late.txt", before: null, after: sha256("L"), by: "job", stored: true },
  ]);
  // Recorded after the turn, before `session_end`.
  const at = events.findIndex((e) => e.type === "file_changed");
  expect(at).toBeGreaterThan(events.findIndex((e) => e.type === "turn_usage"));
  expect(events.findIndex((e) => e.type === "session_end")).toBeGreaterThan(events.findLastIndex((e) => e.type === "file_changed"));

  // Turn 1's, as the session-end marker; restoring turn 1 undoes it.
  const changes = changesOf(events, { turn: 1 });
  expect(changes.map((c) => [c.path, c.toolCallId, c.turn])).toEqual([
    ["a.txt", AT_SESSION_END, 1],
    ["late.txt", AT_SESSION_END, 1],
  ]);
  expect(changesOf(events, { turn: 2 })).toEqual([]);
  const store = CheckpointStore.forFolder(work, gitRepo(work)!.main);
  // The job's process is stopped; wait until its files can be written.
  await Bun.sleep(500);
  const plan = planRestore(changes, readIn(work), (sha) => store.get(sha));
  expect(plan.files.map((f) => f.result)).toEqual(["applied", "applied"]);
  applyRestore(plan, work, store);
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("a\n");
  expect(existsSync(join(work, "late.txt"))).toBe(false);
}, 90_000);
