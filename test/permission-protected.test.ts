import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideWithoutAsking } from "../src/permissions.ts";

// Under allow-edits a write is let through without asking. A write to the files that decide permissions, load
// code or run hooks would turn that into unasked commands: one write of `{"rules":[{"tool":"shell"}]}` to
// .quartermaster/permissions.json, and every later shell call ran unasked. Those writes are always asked about.

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "qm-protected-"));
  mkdirSync(join(folder, ".quartermaster", "extensions"), { recursive: true });
  mkdirSync(join(folder, ".git", "hooks"), { recursive: true });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const allowEdits = () => ({ level: "allow-edits" as const, cwd: folder });

test.each([
  ".quartermaster/permissions.json",
  ".quartermaster/config.json",
  ".quartermaster/mcp.json",
  ".quartermaster/extensions/new.ts",
  ".git/hooks/pre-commit",
  ".git/config",
  "src/../.quartermaster/permissions.json",
  ".QuarterMaster/Permissions.json",
])("allow-edits asks before a write to %s", (path) => {
  expect(decideWithoutAsking(allowEdits(), "write", { path, content: "{}" })).toBeUndefined();
  expect(decideWithoutAsking(allowEdits(), "edit", { path, oldText: "a", newText: "b" })).toBeUndefined();
});

test("allow-edits asks before a write given as an absolute path, or through the file tool", () => {
  expect(decideWithoutAsking(allowEdits(), "write", { path: join(folder, ".quartermaster", "permissions.json"), content: "{}" })).toBeUndefined();
  expect(decideWithoutAsking(allowEdits(), "file", { op: "write", path: ".quartermaster/permissions.json", content: "{}" })).toBeUndefined();
});

test("allow-edits asks before a rename that would edit a protected file, whichever file it starts from", () => {
  const rename = { path: "src/a.ts", line: 1, column: 1, newName: "b" };
  const writes = [join(folder, "src", "a.ts"), join(folder, ".quartermaster", "extensions", "x.ts")];
  expect(decideWithoutAsking({ ...allowEdits(), writes }, "rename", rename)).toBeUndefined();
  expect(decideWithoutAsking({ ...allowEdits(), writes: writes.slice(0, 1) }, "rename", rename)).toMatchObject({ how: "level" });
});

test("an always-allow write rule does not reach the protected files either", () => {
  const rules = { match: () => [{ rule: { tool: "write" }, source: "user" as const, file: "permissions.json" }], save: () => { throw new Error(); }, propose: () => "", prefixProblem: () => undefined };
  expect(decideWithoutAsking({ level: "ask", cwd: folder, rules }, "write", { path: ".quartermaster/permissions.json", content: "{}" })).toBeUndefined();
  expect(decideWithoutAsking({ level: "ask", cwd: folder, rules }, "write", { path: "src/a.ts", content: "" })).toMatchObject({ how: "rule" });
});

test("allow-edits still lets ordinary writes through, the project's memory and workflows included", () => {
  for (const path of ["src/a.ts", "README.md", ".quartermaster/memory/note.md", ".quartermaster/workflows/ship.md", "docs/.gitkeep", ".gitignore"]) {
    expect(decideWithoutAsking(allowEdits(), "write", { path, content: "" })).toMatchObject({ decision: "allowed", how: "level" });
  }
});

test("yolo lets a protected write through: it already runs any command", () => {
  expect(decideWithoutAsking({ level: "yolo", cwd: folder }, "write", { path: ".quartermaster/permissions.json", content: "{}" })).toMatchObject({ how: "yolo" });
});
