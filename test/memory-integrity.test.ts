import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readMemory, verifyMemory } from "../src/memory/edit.ts";
import { SessionMemory } from "../src/memory/session.ts";
import { discoverWorkflows } from "../src/workflows/file.ts";

const original = process.env.QM_HOME;
let root: string, cwd: string, folder: string;
const now = new Date(2026, 11, 15);
const memory = () => new SessionMemory({ cwd, recall: true, recallCount: 1, integrity: true });
const note = (id: string, fields = "") => {
  const path = join(folder, id + ".md");
  writeFileSync(path, `---\ndescription: ${id} quokka deployment checklist\ntype: project\npinned: true\napproved: 2026-12-15\nverified: 2026-12-15\n${fields}---\nReview quokka first.\n`);
  return path;
};
const verify = (id: string) => verifyMemory("project", id, cwd, now, readMemory("project", id, cwd).hash);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-integrity-"));
  process.env.QM_HOME = join(root, "home");
  cwd = join(root, "project");
  folder = join(cwd, ".quartermaster", "memory");
  mkdirSync(folder, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures", "memory", "user"), join(root, "home", "memory"), { recursive: true });
});
afterEach(() => {
  if (original === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = original;
  rmSync(root, { recursive: true, force: true });
});

test("forged verification, stale review and same-size edits cannot authorize automatic use", () => {
  const path = note("quokka");
  const untrusted = memory();
  expect(untrusted.selectStartup(now).text).toBe("");
  expect(untrusted.recall("quokka deployment checklist", now)).toBeUndefined();
  expect(untrusted.get("quokka")?.marks).toContain("needs local verification");
  expect(untrusted.search("quokka")[0]?.marks).toContain("needs local verification");
  expect(() => verifyMemory("project", "quokka", cwd, now, "wrong hash")).toThrow("Memory changed");
  verify("quokka");
  const verified = memory();
  expect(verified.selectStartup(now, true).text).toContain("Review quokka first.");
  expect(verified.recall("quokka deployment checklist", now)?.memories[0]?.id).toBe("quokka");
  const next = memory();
  writeFileSync(path, readFileSync(path, "utf8").replace("first", "never"));
  expect(next.selectStartup(now).text).toBe("");
  expect(next.recall("quokka deployment checklist", now)).toBeUndefined();
  expect(next.get("quokka")?.marks).toContain("needs local verification");
});

test("expired, stale, missing, changed and conflicting evidence withholds even verified pins", () => {
  note("release", 'files: ["app.ts"]\nexpires: 2026-12-16\n');
  note("aged");
  verify("aged");
  verify("release");
  expect(memory().selectStartup(now).text).not.toContain("release");
  writeFileSync(join(cwd, "app.ts"), "first");
  verify("release");
  expect(memory().selectStartup(now).text).toContain("release");
  expect(memory().selectStartup(new Date(2026, 11, 17)).text).not.toContain("release");
  expect(memory().selectStartup(new Date(2027, 0, 16)).text).toBe("");
  writeFileSync(join(cwd, "app.ts"), "second");
  expect(memory().selectStartup(now).text).not.toContain("release");
  note("challenge", 'conflict: {"with":"aged","why":"different results"}\n');
  expect(memory().selectStartup(now).text).toBe("");
});

test("the project workflow requires developer gates and uses configured checks", () => {
  const result = discoverWorkflows(join(import.meta.dir, ".."));
  const workflow = result.workflows.find(w => w.name === "memory-integrity");
  expect(workflow?.stages.map(s => [s.name, s.gate, s.checks])).toEqual([
    ["plan", true, []], ["implement", false, ["typecheck"]], ["challenge", true, ["typecheck"]],
  ]);
});

test("new incoming conflicts apply before the next recall; expired ones no longer block it", () => {
  note("quokka");
  verify("quokka");
  const current = memory();
  note("challenge", 'conflict: {"with":"quokka","why":"recheck"}\nexpires: 2026-12-15\n');
  expect(current.recall("quokka deployment checklist", now)).toBeUndefined();
  expect(current.recall("quokka deployment checklist", new Date(2026, 11, 16))?.memories[0]?.id).toBe("quokka");
});

test("copying a reviewed file to a different path does not copy its local verification", () => {
  const original = note("original");
  verify("original");
  writeFileSync(join(folder, "other.md"), readFileSync(original));
  expect(memory().selectStartup(now).recorded.pinned.map(m => m.id)).toEqual(["original"]);
});

test("integrity withholds project notes when the user memory folder cannot be inspected", () => {
  note("quokka");
  verify("quokka");
  const user = join(root, "home", "memory");
  rmSync(user, { recursive: true });
  writeFileSync(user, "not a memory directory");
  const blocked = memory();
  expect(blocked.selectStartup(now).text).toBe("");
  expect(blocked.recall("quokka deployment checklist", now)).toBeUndefined();
  expect(blocked.notices.length).toBeGreaterThan(0);
});
