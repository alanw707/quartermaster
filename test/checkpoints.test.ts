import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { connect } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { CheckpointStore, sha256 } from "../src/checkpoints/store.ts";
import { continueSession } from "../src/continue.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// Milestone eight: checkpoints of write and edit, the workspace event, the stale-file guard and HEAD moved,
// through the runner in-process over the fake provider. Every record passes the rebuild check (ADR-0013).

let fake: FakeProvider;
let root: string;
let work: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL };

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-checkpoints-"));
  work = join(root, "work");
  mkdirSync(work);
  process.env.QM_HOME = join(root, "home");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
});

afterEach(async () => {
  await fake.stop();
  process.env.QM_HOME = saved.home;
  process.env.QM_ANTHROPIC_BASE_URL = saved.base;
  if (saved.home === undefined) delete process.env.QM_HOME;
  if (saved.base === undefined) delete process.env.QM_ANTHROPIC_BASE_URL;
  try {
    checkRecords(recordFiles());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function recordFiles(): string[] {
  const dir = join(root, "home", "sessions");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)) : [];
}

async function session() {
  const events: RunnerEvent[] = [];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    permissionLevel: "yolo",
    onEvent: (event) => events.push(event),
    extensions: noExtensions(newSessionId()),
  });
  return { s, events, record: () => readEvents(s.record.path) };
}

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });

function gitIn(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

/** A git repository in `work` with one commit of `a.txt`. */
function repository(): string {
  gitIn(work, "init", "-q", "-b", "main");
  writeFileSync(join(work, "a.txt"), "one\n");
  gitIn(work, "add", "a.txt");
  gitIn(work, "commit", "-q", "-m", "first");
  return gitIn(work, "rev-parse", "HEAD");
}

const resultOf = (events: SessionEvent[], id: string) => events.find((e) => e.type === "tool_result" && (e.message as any).toolCallId === id)!;

test("write and edit record file_changed before their tool_result, with both contents stored", async () => {
  fake.script(
    call("w1", "write", { path: "notes/a.txt", content: "alpha\n" }),
    call("e1", "edit", { path: "notes/a.txt", oldText: "alpha", newText: "beta" }),
    { chunks: ["Done."] },
  );
  const { s, record } = await session();
  expect(await s.turn("write then edit")).toBe(true);
  expect(readFileSync(join(work, "notes", "a.txt"), "utf8")).toBe("beta\n");

  const events = record();
  const changes = events.filter((e) => e.type === "file_changed");
  expect(changes.map(({ seq: _s, time: _t, ...rest }) => rest)).toEqual([
    { type: "file_changed", toolCallId: "w1", path: "notes/a.txt", before: null, after: sha256("alpha\n"), by: "write", stored: true },
    { type: "file_changed", toolCallId: "e1", path: "notes/a.txt", before: sha256("alpha\n"), after: sha256("beta\n"), by: "edit", stored: true },
  ]);
  // Each right before its call's result.
  for (const change of changes) expect(events[events.indexOf(change) + 1]).toBe(resultOf(events, String(change.toolCallId)));
  // The contents are in the project's store, outside the folder.
  const store = CheckpointStore.forFolder(work);
  expect(store.get(sha256("alpha\n"))!.toString()).toBe("alpha\n");
  expect(store.get(sha256("beta\n"))!.toString()).toBe("beta\n");
  expect(store.blobs.startsWith(join(root, "home", "checkpoints"))).toBe(true);
});

test("outside git the workspace event names the folder alone, right after session_start", async () => {
  fake.script({ chunks: ["Hi."] });
  const { s, record } = await session();
  await s.turn("hi");
  const events = record();
  expect(events[0]!.type).toBe("session_start");
  // Right after session_start (a session started from a Handoff has its started_from between them).
  const { seq: _s, time: _t, ...workspace } = events[1]!;
  expect(workspace).toEqual({ type: "workspace", cwd: work, dirty: [] });
});

test("in git the workspace event has HEAD, the branch and every dirty file, stored", async () => {
  const head = repository();
  writeFileSync(join(work, "a.txt"), "one\ntwo\n");
  mkdirSync(join(work, "new"));
  writeFileSync(join(work, "new", "b.md"), "untracked\n");
  writeFileSync(join(work, ".gitignore"), "ignored.log\n");
  writeFileSync(join(work, "ignored.log"), "never listed\n");
  fake.script({ chunks: ["Hi."] });
  const { s, record } = await session();
  await s.turn("hi");
  const workspace = record().find((e) => e.type === "workspace")!;
  expect(workspace.cwd).toBe(work);
  expect(workspace.git).toEqual({ head, branch: "main" });
  const dirty = (workspace.dirty as any[]).sort((a, b) => a.path.localeCompare(b.path));
  expect(dirty).toEqual([
    { path: ".gitignore", sha256: sha256("ignored.log\n"), stored: true },
    { path: "a.txt", sha256: sha256("one\ntwo\n"), stored: true },
    { path: "new/b.md", sha256: sha256("untracked\n"), stored: true },
  ]);
  const store = CheckpointStore.forFolder(work);
  expect(store.get(sha256("one\ntwo\n"))!.toString()).toBe("one\ntwo\n");
});

test("a continued session records its workspace again after session_resumed", async () => {
  fake.script({ chunks: ["Hi."] }, { chunks: ["Again."] });
  const { s } = await session();
  await s.turn("hi");
  s.end("user_exit");
  const events: RunnerEvent[] = [];
  const continued = await continueSession(s.record.sessionId, { onEvent: (event) => events.push(event) });
  await continued.turn("again");
  continued.end("user_exit");
  const types = readEvents(s.record.path).map((e) => e.type);
  expect(types[types.indexOf("session_resumed") + 1]).toBe("workspace");
});
