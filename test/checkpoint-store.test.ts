import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CheckpointStore, MAX_STORED_BYTES, projectId, sha256, storable } from "../src/checkpoints/store.ts";
import { statusPaths } from "../src/checkpoints/git.ts";

let root: string;
const saved = process.env.QM_HOME;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-store-"));
  process.env.QM_HOME = join(root, "home");
});

afterEach(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(root, { recursive: true, force: true });
});

test("a blob is stored under QM_HOME by its SHA-256 and read back byte for byte", () => {
  const store = CheckpointStore.forFolder(join(root, "project"));
  const hash = store.put("hello\n");
  expect(hash).toBe(sha256("hello\n"));
  expect(store.blobs).toBe(join(root, "home", "checkpoints", store.project, "blobs"));
  expect(existsSync(join(store.blobs, hash))).toBe(true);
  expect(store.has(hash)).toBe(true);
  expect(store.get(hash)!.toString("utf8")).toBe("hello\n");
  // Stored once: a second put of the same content leaves one file and no temporary.
  expect(store.put(Buffer.from("hello\n"))).toBe(hash);
  expect(readdirSync(store.blobs)).toEqual([hash]);
});

test("a content not stored is not there", () => {
  const store = CheckpointStore.forFolder(root);
  expect(store.has(sha256("never"))).toBe(false);
  expect(store.get(sha256("never"))).toBeUndefined();
  expect(store.get("../../etc")).toBeUndefined();
});

test("binary files and files over 10 MB are hashed but not stored", () => {
  const store = CheckpointStore.forFolder(root);
  const binary = Buffer.from([0x50, 0x4b, 0x00, 0x01]);
  expect(storable(binary)).toBe(false);
  expect(store.keep(binary)).toEqual({ sha256: sha256(binary), stored: false });
  expect(store.has(sha256(binary))).toBe(false);
  expect(() => store.put(binary)).toThrow();

  const large = Buffer.alloc(MAX_STORED_BYTES + 1, 0x61);
  expect(storable(large)).toBe(false);
  expect(store.keep(large).stored).toBe(false);

  const text = Buffer.from("plain text");
  expect(store.keep(text)).toEqual({ sha256: sha256(text), stored: true });
  expect(store.has(sha256(text))).toBe(true);
});

test("the project id is the folder's, or the main worktree's when one is given", () => {
  expect(projectId(root)).toBe(projectId(join(root, ".")));
  expect(projectId(join(root, "worktree"), root)).toBe(projectId(root));
  expect(projectId(join(root, "a"))).not.toBe(projectId(join(root, "b")));
});

test("git's porcelain v2 status is read for every path, a rename's old path included", () => {
  const output = [
    "1 .M N... 100644 100644 100644 aaa bbb src/a.ts",
    "1 A. N... 000000 100644 100644 000 ccc with space.txt",
    "2 R. N... 100644 100644 100644 ddd ddd R100 new name.ts",
    "old name.ts",
    "u UU N... 100644 100644 100644 100644 e1 e2 e3 conflict.ts",
    "? untracked/file.md",
    "",
  ].join("\0");
  expect(statusPaths(output)).toEqual(["src/a.ts", "with space.txt", "new name.ts", "old name.ts", "conflict.ts", "untracked/file.md"]);
  expect(statusPaths("")).toEqual([]);
});
