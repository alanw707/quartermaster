import { changesOf as changesToUndo, planRestore, applyRestore, readIn } from "../src/checkpoints/restore.ts";
import { changesView } from "../src/serve/changes-api.ts";
import { shellJournal, reviewInterruptedShell } from "../src/checkpoints/shell-journal.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { connect } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { CheckpointStore, sha256 } from "../src/checkpoints/store.ts";
import { gitRepo } from "../src/checkpoints/git.ts";
import { diffSnapshots, scanShellTools, ShellScan, type Snapshot } from "../src/checkpoints/shell-scan.ts";
import { hasWritten } from "../src/serve/workspace-api.ts";
import { startFacts } from "../src/serve/sessions-api.ts";
import type { UndescribedTool } from "../src/tools/context.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// Milestone eight, ticket 02: the files a shell command changes, found by a git status scan around it.

let root: string;
let work: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-shell-scan-"));
  work = join(root, "work");
  mkdirSync(work);
  process.env.QM_HOME = join(root, "home");
});

afterEach(() => {
  process.env.QM_HOME = saved.home;
  if (saved.home === undefined) delete process.env.QM_HOME;
  rmSync(root, { recursive: true, force: true });
});

const kept = (text: string) => ({ sha256: sha256(text), stored: true });
const snap = (files: Record<string, string | null>, head: string | null = "h"): Snapshot => ({
  head,
  files: new Map(Object.entries(files).map(([path, text]) => [path, text === null ? null : kept(text)])),
});

// --- diffSnapshots, pure ---

test("diffSnapshots: nothing changed gives nothing", () => {
  expect(diffSnapshots(snap({ "a.txt": "x" }), snap({ "a.txt": "x" }))).toEqual([]);
  expect(diffSnapshots(snap({}), snap({}))).toEqual([]);
});

test("diffSnapshots: a listed file whose hash changed, or that vanished", () => {
  expect(diffSnapshots(snap({ "a.txt": "x", "b.txt": "y" }), snap({ "a.txt": "z", "b.txt": null }))).toEqual([
    { path: "a.txt", before: kept("x"), after: kept("z") },
    { path: "b.txt", before: kept("y"), after: null },
  ]);
});

test("diffSnapshots: a file listed on one side only is a candidate, its other side unlisted (clean)", () => {
  expect(diffSnapshots(snap({ "dirty.txt": "x" }), snap({ "new.txt": "n" }))).toEqual([
    { path: "dirty.txt", before: kept("x") },
    { path: "new.txt", after: kept("n") },
  ]);
});

test("diffSnapshots: a deleted file still deleted is no change", () => {
  expect(diffSnapshots(snap({ "gone.txt": null }), snap({ "gone.txt": null }))).toEqual([]);
});

// --- ShellScan, on real git repositories ---

function gitIn(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

/** A repository in `work` with `a.txt`, `b.txt` and `c.txt` committed, and `*.log` ignored. */
function repository(): void {
  gitIn(work, "init", "-q", "-b", "main");
  gitIn(work, "config", "core.autocrlf", "false");
  writeFileSync(join(work, "a.txt"), "a\n");
  writeFileSync(join(work, "b.txt"), "b\n");
  writeFileSync(join(work, "c.txt"), "c\n");
  writeFileSync(join(work, ".gitignore"), "*.log\n");
  gitIn(work, "add", ".");
  gitIn(work, "commit", "-q", "-m", "first");
}

/** A stand-in shell tool whose command is a function. */
const fakeShell = (run: () => void, fail = false): UndescribedTool<any> => ({
  name: "shell",
  label: "Shell",
  parameters: {} as any,
  async execute() {
    run();
    if (fail) throw new Error("timed out");
    return { content: [{ type: "text", text: "Exit code: 0" }], details: { exitCode: 0 } };
  },
});

const scanOf = () => {
  const repo = gitRepo(work)!;
  const store = CheckpointStore.forFolder(work, repo.main);
  return { scan: new ShellScan(work, repo, store), store };
};

test("a command that edits a tracked file, creates an untracked one, deletes one and edits a dirty one: each is a change, both contents stored", async () => {
  repository();
  writeFileSync(join(work, "c.txt"), "c dirty\n");
  const { scan, store } = scanOf();
  const shell = scan.wrap(
    fakeShell(() => {
      writeFileSync(join(work, "a.txt"), "a edited\n");
      mkdirSync(join(work, "src"));
      writeFileSync(join(work, "src", "new.txt"), "new\n");
      unlinkSync(join(work, "b.txt"));
      writeFileSync(join(work, "c.txt"), "c dirty again\n");
      writeFileSync(join(work, "build.log"), "ignored\n");
    }),
  );
  const result = await shell.execute("s1", {}, undefined, undefined);
  const changes = (result.details as any).changes;
  const byPath = Object.fromEntries(changes.map((c: any) => [c.path, c]));
  expect(Object.keys(byPath).sort()).toEqual(["a.txt", "b.txt", "c.txt", "src/new.txt"]);
  expect(byPath["a.txt"]).toEqual({ path: "a.txt", before: sha256("a\n"), after: sha256("a edited\n"), by: "shell", stored: true });
  expect(byPath["b.txt"]).toEqual({ path: "b.txt", before: sha256("b\n"), after: null, by: "shell", stored: true });
  expect(byPath["c.txt"]).toEqual({ path: "c.txt", before: sha256("c dirty\n"), after: sha256("c dirty again\n"), by: "shell", stored: true });
  expect(byPath["src/new.txt"]).toEqual({ path: "src/new.txt", before: null, after: sha256("new\n"), by: "shell", stored: true });
  // Every content a restore needs is in the store.
  for (const text of ["a\n", "a edited\n", "b\n", "c dirty\n", "c dirty again\n", "new\n"]) expect(store.get(sha256(text))?.toString()).toBe(text);
  // The tool's own details are kept.
  expect((result.details as any).exitCode).toBe(0);
});

test("a dirty file made clean again (restored to HEAD) is a change; a command that changes nothing reports none", async () => {
  repository();
  writeFileSync(join(work, "a.txt"), "a dirty\n");
  const { scan } = scanOf();
  const restore = scan.wrap(fakeShell(() => writeFileSync(join(work, "a.txt"), "a\n")));
  const result = await restore.execute("s1", {}, undefined, undefined);
  expect((result.details as any).changes).toEqual([{ path: "a.txt", before: sha256("a dirty\n"), after: sha256("a\n"), by: "shell", stored: true }]);
  const idle = scan.wrap(fakeShell(() => {}));
  expect((await idle.execute("s2", {}, undefined, undefined)).details).toEqual({ exitCode: 0 });
});

test("a commit of a dirty file changes no content: no change", async () => {
  repository();
  writeFileSync(join(work, "a.txt"), "a dirty\n");
  const { scan } = scanOf();
  const commit = scan.wrap(fakeShell(() => gitIn(work, "commit", "-q", "-am", "second")));
  expect((await commit.execute("s1", {}, undefined, undefined)).details).toEqual({ exitCode: 0 });
});

test("only files inside the session's folder are scanned", async () => {
  repository();
  mkdirSync(join(work, "sub"));
  const sub = join(work, "sub");
  const repo = gitRepo(sub)!;
  const scan = new ShellScan(sub, repo, CheckpointStore.forFolder(sub, repo.main));
  const shell = scan.wrap(
    fakeShell(() => {
      writeFileSync(join(work, "a.txt"), "outside\n");
      writeFileSync(join(sub, "in.txt"), "inside\n");
    }),
  );
  const changes = ((await shell.execute("s1", {}, undefined, undefined)).details as any).changes;
  expect(changes).toEqual([{ path: "in.txt", before: null, after: sha256("inside\n"), by: "shell", stored: true }]);
});

test("a failed command's changes are kept for the runner, once", async () => {
  repository();
  const { scan } = scanOf();
  const shell = scan.wrap(fakeShell(() => writeFileSync(join(work, "a.txt"), "half\n"), true));
  await expect(shell.execute("s1", {}, undefined, undefined)).rejects.toThrow("timed out");
  expect(scan.takeFailed("s1").map((c) => c.path)).toEqual(["a.txt"]);
  expect(scan.takeFailed("s1")).toEqual([]);
});

test("outside git nothing is wrapped", () => {
  const tool = fakeShell(() => {});
  expect(gitRepo(work)).toBeUndefined();
  expect(scanShellTools([tool], undefined)[0]).toBe(tool);
});

test("hasWritten: a record with a workspace event counts file_changed only; an older record keeps the shell-call rule", () => {
  const call = { type: "tool_call", toolCallId: "c1", name: "shell" } as unknown as SessionEvent;
  const workspace = { type: "workspace", cwd: "x", dirty: [] } as unknown as SessionEvent;
  expect(hasWritten([call])).toBe(true);
  expect(hasWritten([workspace, call])).toBe(false);
  expect(hasWritten([workspace, call, { type: "file_changed", toolCallId: "c1" } as unknown as SessionEvent])).toBe(true);
});

test("the session facts say shell changes are not tracked outside git", () => {
  const start = { type: "session_start" } as SessionEvent;
  expect(startFacts([start, { type: "workspace", cwd: "x", dirty: [] } as unknown as SessionEvent]).shellUntracked).toBe(true);
  expect(startFacts([start, { type: "workspace", cwd: "x", git: { head: null, branch: "main" }, dirty: [] } as unknown as SessionEvent]).shellUntracked).toBeUndefined();
  // A record written before milestone eight says nothing.
  expect(startFacts([start]).shellUntracked).toBeUndefined();
});

// --- Through the runner, over the fake provider ---

let fake: FakeProvider | undefined;

async function runSession(script: unknown[]) {
  fake = startFakeProvider();
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  try {
    fake.script(...(script as any));
    const s = new Session({
      connection: await connect("anthropic", "claude-sonnet-4-5"),
      cwd: work,
      permissionLevel: "yolo",
      onEvent: () => {},
      extensions: noExtensions(newSessionId()),
    });
    expect(await s.turn("go")).toBe(true);
    s.end("user_exit");
    return readEvents(s.record.path);
  } finally {
    await fake.stop();
    process.env.QM_ANTHROPIC_BASE_URL = saved.base;
    if (saved.base === undefined) delete process.env.QM_ANTHROPIC_BASE_URL;
    const dir = join(root, "home", "sessions");
    checkRecords(existsSync(dir) ? readdirSync(dir).map((f) => join(dir, f)) : []);
  }
}

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const changesOf = (events: SessionEvent[]) => events.filter((e) => e.type === "file_changed").map(({ seq: _s, time: _t, ...rest }) => rest);

test("a shell call's changes are recorded as file_changed right before its tool_result, contents stored; the rebuild check passes", async () => {
  repository();
  const events = await runSession([
    call("sh1", "shell", { command: "Set-Content -NoNewline -Path a.txt -Value 'A'; Set-Content -NoNewline -Path made.txt -Value 'M'; Remove-Item b.txt" }),
    { chunks: ["Done."] },
  ]);
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("A");
  const changes = changesOf(events);
  expect(changes).toEqual([
    { type: "file_changed", logicalTurn: 1, toolCallId: "sh1", path: "a.txt", before: sha256("a\n"), after: sha256("A"), by: "shell", stored: true },
    { type: "file_changed", logicalTurn: 1, toolCallId: "sh1", path: "b.txt", before: sha256("b\n"), after: null, by: "shell", stored: true },
    { type: "file_changed", logicalTurn: 1, toolCallId: "sh1", path: "made.txt", before: null, after: sha256("M"), by: "shell", stored: true },
  ]);
  const last = events.findLastIndex((e) => e.type === "file_changed");
  expect(events[last + 1]!.type).toBe("tool_result");
  const store = CheckpointStore.forFolder(work, gitRepo(work)!.main);
  for (const text of ["a\n", "A", "b\n", "M"]) expect(store.get(sha256(text))?.toString()).toBe(text);
  expect(hasWritten(events)).toBe(true);
}, 60_000);

test("a shell change is not seen: an edit after it is refused until the file is read", async () => {
  repository();
  const events = await runSession([
    call("r1", "read", { path: "a.txt" }),
    call("sh1", "shell", { command: "Set-Content -NoNewline -Path a.txt -Value 'changed'" }),
    call("e1", "edit", { path: "a.txt", oldText: "changed", newText: "edited" }),
    { chunks: ["Done."] },
  ]);
  const edit = events.find((e) => e.type === "tool_result" && (e.message as any).toolCallId === "e1")!.message as any;
  expect(edit.isError).toBe(true);
  expect(edit.content[0].text).toContain("changed since you last read it");
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("changed");
}, 60_000);

test("shell behind the lookup, through use_tool, is scanned too", async () => {
  repository();
  mkdirSync(join(work, ".quartermaster"));
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ tools: { lookup: ["shell"] } }));
  const events = await runSession([
    call("u1", "use_tool", { name: "shell", arguments: { command: "Set-Content -NoNewline -Path a.txt -Value 'via lookup'" } }),
    { chunks: ["Done."] },
  ]);
  expect(changesOf(events)).toEqual([
    { type: "file_changed", logicalTurn: 1, toolCallId: "u1", path: "a.txt", before: sha256("a\n"), after: sha256("via lookup"), by: "shell", stored: true },
  ]);
}, 60_000);

test("outside git a shell call records nothing, and the facts say so", async () => {
  writeFileSync(join(work, "a.txt"), "a\n");
  const events = await runSession([call("sh1", "shell", { command: "Set-Content -NoNewline -Path a.txt -Value 'A'" }), { chunks: ["Done."] }]);
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("A");
  expect(changesOf(events)).toEqual([]);
  expect(startFacts(events).shellUntracked).toBe(true);
}, 60_000);

test("a clean LF file under autocrlf keeps its exact pre-shell bytes for Restore", () => {
  repository();
  gitIn(work, "config", "core.autocrlf", "true");
  const { scan, store } = scanOf();
  const before = scan.snapshot()!;
  writeFileSync(join(work, "b.txt"), "b\nfour\r\n");
  const changes = scan.changes(before, scan.snapshot()!);
  expect(changes).toEqual([{ path: "b.txt", before: sha256("b\n"), after: sha256("b\nfour\r\n"), by: "shell", stored: true }]);
  expect(store.get(sha256("b\n"))?.toString()).toBe("b\n");
});

test("an interrupted shell has a separate review, tied to the command, checkout and intact checkpoint", async () => {
  repository();
  const { store } = scanOf();
  const events: SessionEvent[] = [{ seq: 0, type: "tool_call", toolCallId: "s", time: "" }];
  const journal = shellJournal(work, store, (toolCallId, checkpoint) => events.push({ seq: 1, type: "shell_checkpoint", time: "", toolCallId, ...checkpoint }));
  const scan = new ShellScan(work, gitRepo(work)!, store, journal);
  const review = () => reviewInterruptedShell(events, "s", 1, work, store, scan);
  expect(review()).toBeUndefined();
  await scan.wrap(fakeShell(() => writeFileSync(join(work, "a.txt"), "new"))).execute("s", {}, undefined, undefined);
  expect(review()?.files[0]?.before).toBe(sha256("a\n"));
  gitIn(work, "switch", "-qc", "other");
  expect(review()).toMatchObject({ files: [], note: expect.stringContaining("branch or commit") });
  gitIn(work, "switch", "-q", "main");
  const hash = String(events[1]!.manifest);
  const manifest = JSON.parse(store.get(hash)!.toString());
  events[1]!.manifest = store.put(JSON.stringify({ ...manifest, files: [["../outside", null]] }));
  expect(review()?.files).toEqual([]);
  events[1]!.manifest = hash;
  writeFileSync(join(store.blobs, hash), "broken");
  expect(review()).toMatchObject({ files: [], note: expect.stringContaining("unavailable") });
  events.push({ seq: 2, time: "", type: "tool_call", toolCallId: "s" });
  expect(review()).toBeUndefined();
});

function restoreAfterShell(run: () => void) {
  const { scan, store } = scanOf();
  const before = scan.snapshot()!;
  run();
  const changes = scan.changes(before, scan.snapshot()!);
  const events: SessionEvent[] = changes.map((change, seq) => ({ time: "", seq, type: "file_changed", toolCallId: "s1", ...change }));
  const plan = planRestore(changesToUndo(events), readIn(work), hash => store.get(hash));
  const view = changesView(events, store);
  applyRestore(plan, work, store);
  return { changes, plan: plan.files, files: view.turns[0]!.files };
}

test("a clean file with mixed line endings is never restored with guessed bytes", () => {
  repository();
  writeFileSync(join(work, ".gitattributes"), "*.txt text eol=crlf\n");
  const original = "one\r\ntwo\nthree\r\n";
  writeFileSync(join(work, "a.txt"), original);
  gitIn(work, "add", ".");
  gitIn(work, "commit", "-qm", "mixed");
  expect(gitIn(work, "status", "--porcelain")).toBe("");
  const after = "shell output\n";
  const { plan, files } = restoreAfterShell(() => writeFileSync(join(work, "a.txt"), after));
  expect(plan[0]).toMatchObject({ result: "skipped", reason: expect.stringContaining("original") });
  expect(files[0]?.note).toContain("original");
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe(after);
});

test("a clean CRLF file under eol=lf is restored byte for byte, even without a final newline", () => {
  repository();
  writeFileSync(join(work, ".gitattributes"), "*.txt text eol=lf\n");
  const original = "one\r\ntwo\r\nthree";
  writeFileSync(join(work, "a.txt"), original);
  gitIn(work, "add", ".");
  gitIn(work, "commit", "-qm", "crlf");
  expect(gitIn(work, "status", "--porcelain")).toBe("");
  const { plan } = restoreAfterShell(() => unlinkSync(join(work, "a.txt")));
  expect(plan[0]?.result).toBe("applied");
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe(original);
});

test("revealing previously ignored files never makes them eligible for deletion by Restore", () => {
  repository();
  writeFileSync(join(work, ".gitignore"), "*.log\ncache/\n");
  mkdirSync(join(work, "cache"));
  writeFileSync(join(work, "cache", "notes.txt"), "keep the notes");
  writeFileSync(join(work, "old.log"), "keep the log");
  const { plan } = restoreAfterShell(() => {
    writeFileSync(join(work, ".gitignore"), "");
    writeFileSync(join(work, "new.txt"), "created by shell");
  });
  expect(plan.find(f => f.path === "new.txt")?.result).toBe("applied");
  expect(existsSync(join(work, "new.txt"))).toBe(false);
  for (const path of ["cache/notes.txt", "old.log"]) {
    expect(plan.find(f => f.path === path)?.result).toBe("skipped");
    expect(readFileSync(join(work, path), "utf8")).toContain("keep");
  }
});

test("missing checkout evidence cannot become a deletion, including in a turn with a later edit", () => {
  repository();
  const { scan, store } = scanOf();
  const before = scan.snapshot()!;
  writeFileSync(join(work, "a.txt"), "from shell");
  const after = scan.snapshot()!;
  for (const snapshot of [{ ...before, head: "f".repeat(40) }, { ...before, sizes: undefined }]) {
    const changes = scan.changes(snapshot, after);
    expect(changes).toMatchObject([{ path: "a.txt", stored: false, beforeUnavailable: "checkout" }]);
    const events: SessionEvent[] = [
      { time: "", seq: 1, type: "file_changed", toolCallId: "a", ...changes[0] },
      { time: "", seq: 2, type: "file_changed", toolCallId: "b", path: "a.txt", by: "edit", stored: true,
        before: sha256("from shell"), after: store.keep(Buffer.from("later")).sha256 },
    ];
    const plan = planRestore(changesToUndo(events), () => Buffer.from("later"), hash => store.get(hash));
    expect(plan.files[0]?.result).toBe("skipped");
    expect(changesView(events, store).turns[0]?.files[0]?.note).toContain("original");
  }
});

test("an ignore rule for a directory does not hide a different new file with the same prefix", () => {
  repository();
  writeFileSync(join(work, ".gitignore"), "cache/\n");
  mkdirSync(join(work, "cache"));
  writeFileSync(join(work, "cache", "private.txt"), "old");
  const { plan } = restoreAfterShell(() => writeFileSync(join(work, "cached.txt"), "new"));
  expect(plan).toMatchObject([{ path: "cached.txt", result: "applied" }]);
  expect(readFileSync(join(work, "cache", "private.txt"), "utf8")).toBe("old");
  expect(existsSync(join(work, "cached.txt"))).toBe(false);
});
