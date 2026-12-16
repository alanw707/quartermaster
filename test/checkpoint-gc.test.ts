import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BLOB_GRACE_MS, blobReferences, removeUnreferencedBlobs, unreferencedBlobs } from "../src/checkpoints/gc.ts";
import { sha256 } from "../src/checkpoints/store.ts";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * Checkpoint blobs no record refers to (milestone eight, ticket 09): a blob is
 * kept while a live or trashed record's `file_changed`, `workspace` or
 * `restored` names it, and while it is new; `qm sessions delete` removes the rest
 * of the deleted session's project.
 */

let root: string | undefined;
let box: Sandbox | undefined;
let fake: FakeProvider | undefined;

afterEach(async () => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
  await fake?.stop();
  fake = undefined;
  box?.cleanup();
  box = undefined;
});

const h = (text: string) => sha256(text);
const event = (seq: number, type: string, fields: Record<string, unknown>) => ({ seq, time: "2026-12-11T00:00:00.000Z", type, ...fields }) as SessionEvent;
// Exact seconds avoid fractional NTFS mtimes racing a millisecond clock.
const NOW = Date.UTC(2025, 0, 1);
const HOUR_AGO = (NOW - 2 * BLOB_GRACE_MS) / 1000;

/** Put `texts` as blobs of `project` under `home`, aged past the grace period unless `fresh`. */
function blobs(home: string, project: string, texts: string[], fresh = false): void {
  const folder = join(home, "checkpoints", project, "blobs");
  mkdirSync(folder, { recursive: true });
  for (const text of texts) {
    const file = join(folder, h(text));
    writeFileSync(file, text);
    const stamp = fresh ? NOW / 1000 : HOUR_AGO;
    utimesSync(file, stamp, stamp);
  }
}

function record(path: string, events: SessionEvent[]): string {
  writeFileSync(path, events.map((one) => JSON.stringify(one)).join("\n") + "\n");
  return path;
}

test("a record refers to its file_changed before and after, its workspace dirty files and its restored files; nothing else", () => {
  const names = blobReferences([
    event(0, "session_start", { cwd: "x" }),
    event(1, "workspace", { cwd: "x", dirty: [{ path: "d.txt", sha256: h("dirty"), stored: true }, { path: "gone.txt", sha256: null, stored: true }] }),
    event(2, "file_changed", { toolCallId: "t", path: "a.txt", before: h("a0"), after: h("a1"), by: "edit", stored: true }),
    event(3, "file_changed", { toolCallId: "u", path: "n.txt", before: null, after: h("new"), by: "write", stored: true }),
    event(4, "restored", { toolCallIds: ["t"], files: [{ path: "a.txt", result: "applied", before: h("a1"), after: h("a2") }] }),
    event(5, "tool_result", { message: { details: { fileSha256: h("read") } } }),
  ]);
  expect([...names].sort()).toEqual([h("dirty"), h("a0"), h("a1"), h("new"), h("a2")].sort());
});

test("unreferenced blobs are those no given record names, past the grace period; removing takes only them", () => {
  root = mkdtempSync(join(tmpdir(), "qm-gc-"));
  const home = join(root, "home");
  blobs(home, "p1", ["kept", "trashed", "orphan"]);
  blobs(home, "p1", ["fresh"], true);
  blobs(home, "p2", ["other"]);
  const live = record(join(root, "live.jsonl"), [event(0, "file_changed", { path: "a", before: null, after: h("kept") })]);
  const trashed = record(join(root, "trashed.jsonl"), [event(0, "workspace", { dirty: [{ path: "b", sha256: h("trashed") }] })]);

  expect(unreferencedBlobs(home, "p1", [live, trashed], { now: NOW })).toEqual([h("orphan")]);
  // A fresh blob may be a running session's change not recorded yet; with no grace it goes too.
  expect(unreferencedBlobs(home, "p1", [live, trashed], { now: NOW, graceMs: 0 }).sort()).toEqual([h("orphan"), h("fresh")].sort());
  const atAge = (age: number) => unreferencedBlobs(home, "p1", [live, trashed], { now: NOW + age });
  expect(atAge(BLOB_GRACE_MS - 1)).not.toContain(h("fresh"));
  expect(atAge(BLOB_GRACE_MS)).toContain(h("fresh"));
  // A record that cannot be read: nothing is safe to remove.
  const broken = join(root, "broken.jsonl");
  writeFileSync(broken, "{not json\n{\"seq\":1}\n");
  expect(unreferencedBlobs(home, "p1", [live, broken])).toEqual([]);
  // A project with no store: nothing.
  expect(unreferencedBlobs(home, "nope", [live])).toEqual([]);

  expect(removeUnreferencedBlobs(home, "p1", [live, trashed], { now: NOW })).toEqual([h("orphan")]);
  expect(readdirSync(join(home, "checkpoints", "p1", "blobs")).sort()).toEqual([h("kept"), h("trashed"), h("fresh")].sort());
  // Another project's blobs are never looked at.
  expect(readdirSync(join(home, "checkpoints", "p2", "blobs"))).toEqual([h("other")]);
});

test("qm sessions delete removes the project's blobs no live or trashed record refers to, and keeps the trashed session's", async () => {
  box = sandbox();
  fake = startFakeProvider();
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ permissionLevel: "yolo" }));
  const session = async (path: string, content: string) => {
    fake!.script({ chunks: [], toolUse: { name: "write", input: { path, content } } }, { chunks: ["Done."] });
    const run = await box!.run(RUN, "go\n", env);
    expect(run.code).toBe(0);
  };
  await session("a.txt", "first\n");
  await session("b.txt", "second\n");
  // Two sessions can start in one second. Their random ID suffixes do not preserve order.
  const idFor = (path: string) => String(box!.records().find(events => events.some(e => e.type === "file_changed" && e.path === path))![0]!.sessionId);
  const first = idFor("a.txt"), second = idFor("b.txt");
  const projects = readdirSync(join(box.home, "checkpoints"));
  expect(projects).toHaveLength(1);
  const folder = join(box.home, "checkpoints", projects[0]!, "blobs");
  // Every blob aged past the grace period, and an orphan nothing names.
  writeFileSync(join(folder, h("orphan")), "orphan");
  for (const name of readdirSync(folder)) utimesSync(join(folder, name), HOUR_AGO, HOUR_AGO);
  writeFileSync(join(folder, h("fresh orphan")), "fresh orphan");

  const deleted = await box.run(["sessions", "delete", first!], "", env);
  expect(deleted.code).toBe(0);
  // The orphan is gone; the trashed session's blob stays (a trashed session must restore whole), and so does the fresh one.
  expect(existsSync(join(folder, h("orphan")))).toBe(false);
  expect(existsSync(join(folder, h("first\n")))).toBe(true);
  expect(existsSync(join(folder, h("second\n")))).toBe(true);
  expect(existsSync(join(folder, h("fresh orphan")))).toBe(true);

  // Once the trash is emptied of the first, the next delete takes its blob; the second's, trashed now, stays.
  rmSync(join(box.home, "trash", "sessions", `${first}.jsonl`));
  expect((await box.run(["sessions", "delete", second!], "", env)).code).toBe(0);
  expect(existsSync(join(folder, h("first\n")))).toBe(false);
  expect(existsSync(join(folder, h("second\n")))).toBe(true);
}, 60_000);

const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

test("only outstanding shell scans pin their index and dirty files, reviews keep both sides", () => {
  root = mkdtempSync(join(tmpdir(), "qm-shell-gc-"));
  const manifest = JSON.stringify({ files: [["dirty", { sha256: h("dirty"), stored: true }], ["gone", null]] });
  blobs(root, "p", ["dirty", "later", "index", manifest]);
  const path = join(root, "live.jsonl");
  const start = event(0, "shell_checkpoint", { toolCallId: "s", manifest: h(manifest), sizes: h("index") });
  const done = event(2, "tool_result", { message: { toolCallId: "s" } });
  record(path, [start]);
  expect(unreferencedBlobs(root, "p", [path])).toEqual([h("later")]);
  record(path, [start, event(1, "shell_review", { files: [{ before: h("dirty"), after: h("later") }] }), done]);
  expect(unreferencedBlobs(root, "p", [path]).sort()).toEqual([h(manifest), h("index")].sort());
});
