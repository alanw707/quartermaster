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
import { SeenFiles, textSha256 } from "../src/checkpoints/seen.ts";
import { CheckpointStore, sha256 } from "../src/checkpoints/store.ts";
import { continueSession } from "../src/continue.ts";
import { headMovedText } from "../src/checkpoints/head.ts";
import { cliText } from "../src/cli-output.ts";
import { exchange } from "../src/exchange.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

test("evidence distinguishes missing snapshots from stale ones without trusting shell reads", () => {
  const cwd = tmpdir(), path = "sample.ts", full = join(cwd, path);
  const seen = new SeenFiles(true);
  const bytes = Buffer.from("first");
  const details = { fileSha256: textSha256(bytes) };
  seen.check(full, path, null);
  for (const name of ["shell", "grep"]) {
    seen.noteResult(cwd, { name, args: { path } }, details);
    expect(() => seen.check(full, path, bytes)).toThrow(/No file snapshot.*read tool on "sample.ts"/);
    expect(seen.get(full)).toBeUndefined();
  }
  seen.noteResult(cwd, { name: "read", args: { path } }, details);
  seen.check(full, path, bytes);
  const newer = Buffer.from("second");
  expect(() => seen.check(full, path, newer)).toThrow(/File changed.*read tool/);
  expect(seen.get(full)).toBe(details.fileSha256);
  seen.noteResult(cwd, { name: "read", args: { path } }, { fileSha256: textSha256(newer) });
  seen.check(full, path, newer);
});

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

async function session(hear: (event: RunnerEvent) => void = () => {}) {
  const events: RunnerEvent[] = [];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    permissionLevel: "yolo",
    onEvent: (event) => {
      events.push(event);
      hear(event);
    },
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

test("evidence refuses a blind overwrite, then accepts a reviewed retry", async () => {
  writeFileSync(join(root, "home", "config.json"), JSON.stringify({ contextPolicy: "maximum", summarisers: ["evidence"] }));
  writeFileSync(join(work, "a.txt"), "original");
  fake.script(
    call("blind", "write", { path: "a.txt", content: "blind" }),
    call("review", "read", { path: "a.txt" }),
    call("retry", "write", { path: "a.txt", content: "reviewed" }),
    { chunks: ["Done."] },
  );
  const { s, record } = await session();
  expect(await s.turn("update a.txt")).toBe(true);
  const events = record();
  expect((resultOf(events, "blind").message as any).content[0].text).toContain('read tool on "a.txt"');
  expect((resultOf(events, "review").message as any).content[0].text).toContain("original");
  expect(events.filter(e => e.type === "file_changed").map(e => e.toolCallId)).toEqual(["retry"]);
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("reviewed");
});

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
    { type: "file_changed", logicalTurn: 1, toolCallId: "w1", path: "notes/a.txt", before: null, after: sha256("alpha\n"), by: "write", stored: true },
    { type: "file_changed", logicalTurn: 1, toolCallId: "e1", path: "notes/a.txt", before: sha256("alpha\n"), after: sha256("beta\n"), by: "edit", stored: true },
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

test("an edit is refused when the file changed on disk between the read and the edit", async () => {
  writeFileSync(join(work, "a.txt"), "one\n");
  fake.script(
    call("r1", "read", { path: "a.txt" }),
    call("e1", "edit", { path: "a.txt", oldText: "one", newText: "uno" }),
    { chunks: ["Refused."] },
  );
  // Another session, or the developer, changes the file once the read has returned.
  const { s, record } = await session((event) => {
    if (event.type === "tool_result" && event.toolCallId === "r1") writeFileSync(join(work, "a.txt"), "one\ntheirs\n");
  });
  await s.turn("edit it");
  const recorded = record();
  expect((resultOf(recorded, "r1").message as any).details.fileSha256).toBe(sha256("one\n"));
  const refused = resultOf(recorded, "e1").message as any;
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toBe("a.txt changed since you last read it. Read it again before changing it.");
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("one\ntheirs\n");
  expect(recorded.some((e) => e.type === "file_changed")).toBe(false);
});

test("write over an existing file the session never read is refused; a new file is written; read first, it is replaced", async () => {
  writeFileSync(join(work, "old.txt"), "theirs\n");
  fake.script(
    call("w1", "write", { path: "old.txt", content: "mine\n" }),
    call("w2", "write", { path: "new.txt", content: "fresh\n" }),
    call("r1", "read", { path: "old.txt" }),
    call("w3", "write", { path: "old.txt", content: "mine\n" }),
    call("e1", "edit", { path: "new.txt", oldText: "fresh", newText: "fresher" }),
    { chunks: ["Done."] },
  );
  const { s, record } = await session();
  await s.turn("write them");
  const recorded = record();
  expect((resultOf(recorded, "w1").message as any).content[0].text).toBe("old.txt changed since you last read it. Read it again before changing it.");
  expect((resultOf(recorded, "w2").message as any).isError).toBe(false);
  expect((resultOf(recorded, "w3").message as any).isError).toBe(false);
  // Its own write counts as seen: the edit after it goes through.
  expect((resultOf(recorded, "e1").message as any).isError).toBe(false);
  expect(readFileSync(join(work, "old.txt"), "utf8")).toBe("mine\n");
  expect(readFileSync(join(work, "new.txt"), "utf8")).toBe("fresher\n");
});

test("a continued session remembers what it read, from its record", async () => {
  writeFileSync(join(work, "a.txt"), "one\n");
  fake.script(call("r1", "read", { path: "a.txt" }), { chunks: ["Read."] }, call("e1", "edit", { path: "a.txt", oldText: "one", newText: "uno" }), { chunks: ["Edited."] });
  const { s } = await session();
  await s.turn("read it");
  s.end("user_exit");
  const continued = await continueSession(s.record.sessionId, { onEvent: () => {} });
  await continued.turn("now edit it");
  continued.end("user_exit");
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("uno\n");
});

test("HEAD moved between turns is recorded and sent before the developer's message, by Quartermaster", async () => {
  const first = repository();
  fake.script({ chunks: ["One."] }, { chunks: ["Two."] }, { chunks: ["Three."] });
  const { s, events, record } = await session();
  await s.turn("first");
  writeFileSync(join(work, "b.txt"), "b\n");
  gitIn(work, "add", "b.txt");
  gitIn(work, "commit", "-q", "-m", "add b");
  const second = gitIn(work, "rev-parse", "HEAD");
  await s.turn("second");
  // Nothing moved since: no notice.
  await s.turn("third");

  const recorded = record();
  const moved = recorded.filter((e) => e.type === "head_moved");
  expect(moved).toHaveLength(1);
  expect(moved[0]).toMatchObject({ from: first, to: second, commits: [{ sha: second, subject: "add b" }] });
  const text = headMovedText({ from: first, to: second, commits: [{ sha: second, subject: "add b" }] });
  expect(text).toBe(
    `HEAD moved from ${first.slice(0, 7)} to ${second.slice(0, 7)} since your last turn. 1 new commit: ${second.slice(0, 7)} add b. Files may have changed; read them again before relying on what you read earlier.`,
  );
  // Recorded at the turn's start, then the notice, then the developer's message.
  const at = recorded.indexOf(moved[0]!);
  expect(recorded[at + 1]).toMatchObject({ type: "user_message", by: "quartermaster", notice: "head_moved" });
  expect((recorded[at + 1]!.message as any).content[0].text).toBe(text);
  expect((recorded[at + 2]!.message as any).content[0].text).toBe("second");
  // Sent to the model, in that order.
  const sent = JSON.stringify(fake.requests[1]!.json.messages.slice(-2));
  expect(sent.indexOf(text.slice(0, 30))).toBeLessThan(sent.indexOf("second"));
  // Told on the stream after turn_started, and printed by qm run.
  const told = events.filter((e) => e.type === "turn_started" || e.type === "head_moved").map((e) => e.type);
  expect(told).toEqual(["turn_started", "turn_started", "head_moved", "turn_started"]);
  const event = events.find((e) => e.type === "head_moved")!;
  expect(cliText(event)).toEqual({ out: "", err: `qm: ${text}\n` });
  // The Exchange shows it as one quiet line, not as a message.
  const items = exchange(recorded);
  expect(items.filter((item) => item.kind === "head_moved").map((item) => (item as any).text)).toEqual([text]);
  expect(items.filter((item) => item.kind === "user").map((item) => (item as any).text)).toEqual(["first", "second", "third"]);
});

test("a commit made while the session was ended is told at the continued session's first turn", async () => {
  const first = repository();
  fake.script({ chunks: ["One."] }, { chunks: ["Two."] });
  const { s } = await session();
  await s.turn("first");
  s.end("user_exit");
  writeFileSync(join(work, "a.txt"), "changed\n");
  gitIn(work, "commit", "-q", "-am", "while away");
  const second = gitIn(work, "rev-parse", "HEAD");
  const continued = await continueSession(s.record.sessionId, { onEvent: () => {} });
  await continued.turn("back");
  continued.end("user_exit");
  const recorded = readEvents(s.record.path);
  expect(recorded.filter((e) => e.type === "head_moved")).toMatchObject([{ from: first, to: second, commits: [{ sha: second, subject: "while away" }] }]);
});
