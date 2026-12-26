import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nearestMemories } from "../extensions/retro/index.ts";
import { verifyMemory } from "../src/memory/edit.ts";
import { parseMemory } from "../src/memory/files.ts";
import { fileKey, hashFiles, marksOf, memoryFlags, staleMemories, STALE_DAYS, type Provenanced } from "../src/memory/provenance.ts";
import { memoryGetTool, memorySearchTool } from "../src/tools/memory.ts";
import { SessionMemory } from "../src/memory/session.ts";
import { applyProposal, draftProposals, type Proposal } from "../src/proposals.ts";
import { sha256 } from "../src/requests.ts";

/**
 * Stale and conflicting memories (milestone thirteen, ticket 02):
 * `staleMemories` and the flags, pure; conflict proposals from the
 * retrospective, accepted into a `conflict` field; the flags at recall; and
 * the retrospective's list of memories that may be stale.
 */

let root: string;
let home: string;
let work: string;
const savedHome = process.env.QM_HOME;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-stale-"));
  home = join(root, "home");
  work = join(root, "work");
  mkdirSync(join(home, "memory"), { recursive: true });
  mkdirSync(join(work, ".quartermaster", "memory"), { recursive: true });
  process.env.QM_HOME = home;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = savedHome;
  rmSync(root, { recursive: true, force: true });
});

const projectFile = (id: string) => join(work, ".quartermaster", "memory", `${id}.md`);
const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};
const NOW = new Date(2026, 11, 11);
/** Unrelated, approved and fresh memories, so that BM25 finds the words of the ones under test rare enough to recall. */
function fillers(): void {
  for (const [id, words] of [["colours-111111", "British spelling of colour"], ["paths-222222", "Windows paths with forward slashes"], ["records-333333", "Session records are JSONL files"]] as const) {
    write(projectFile(id), `---\ndescription: ${words}\ntype: project\napproved: 2026-12-10\nverified: 2026-12-10\n---\n${words}\n`);
  }
}
const memory = (id: string, fields: Partial<Provenanced> = {}): Provenanced => ({ id, path: projectFile(id), layer: "project", source: [], files: [], ...fields });

// ------------------------------------------------------------ pure

test("staleMemories: last verified (or approved, or created) more than 30 days ago", () => {
  const memories = [
    memory("verified-recently", { verified: "2026-12-01", created: "2026-01-01" }),
    memory("verified-31-days", { verified: "2026-11-10" }),
    memory("verified-30-days", { verified: "2026-11-11" }),
    memory("approved-only", { approved: "2026-10-01" }),
    memory("created-only", { created: "2026-09-01" }),
    memory("no-date"),
    memory("superseded", { created: "2026-01-01", supersededBy: "x" }),
    memory("retired", { created: "2026-01-01", retired: true }),
  ];
  expect(STALE_DAYS).toBe(30);
  expect(staleMemories(memories, new Map(), NOW)).toEqual([
    { id: "verified-31-days", path: projectFile("verified-31-days"), reasons: [{ kind: "age", since: "2026-11-10", days: 31 }] },
    { id: "approved-only", path: projectFile("approved-only"), reasons: [{ kind: "age", since: "2026-10-01", days: 71 }] },
    { id: "created-only", path: projectFile("created-only"), reasons: [{ kind: "age", since: "2026-09-01", days: 101 }] },
  ]);
});

test("staleMemories: a file it names changed or is gone since its hash was recorded; a file with no hash, or not hashed, is not judged", () => {
  const file = (path: string) => fileKey(join(work, path));
  const memories = [
    memory("same", { verified: "2026-12-10", files: [{ path: "src/a.ts", hash: "sha256:a" }] }),
    memory("changed", { verified: "2026-12-10", files: [{ path: "src/a.ts", hash: "sha256:old" }, { path: "src/b.ts", hash: "sha256:b" }] }),
    memory("gone", { verified: "2026-12-10", files: [{ path: "src/gone.ts", hash: "sha256:g" }] }),
    memory("no-hash", { verified: "2026-12-10", files: [{ path: "src/a.ts" }] }),
    memory("not-hashed", { verified: "2026-12-10", files: [{ path: "src/other.ts", hash: "sha256:o" }] }),
  ];
  const hashes = new Map<string, string | null>([
    [file("src/a.ts"), "sha256:a"],
    [file("src/b.ts"), "sha256:b"],
    [file("src/gone.ts"), null],
  ]);
  expect(staleMemories(memories, hashes, NOW)).toEqual([
    { id: "changed", path: projectFile("changed"), reasons: [{ kind: "file", file: "src/a.ts", was: "sha256:old", now: "sha256:a" }] },
    { id: "gone", path: projectFile("gone"), reasons: [{ kind: "file", file: "src/gone.ts", was: "sha256:g", now: null }] },
  ]);
});

test("the flags: unapproved, stale, and a conflict flags both memories; the marks name them", () => {
  const memories = [
    memory("a", { approved: "2026-12-10", verified: "2026-12-10", conflict: { with: "b", session: "s1", why: "they disagree" } }),
    memory("b", { approved: "2026-12-10", verified: "2026-12-10" }),
    memory("c", { created: "2026-01-01" }),
    memory("d", { approved: "2026-12-10", verified: "2026-12-10", conflict: { session: "s2", why: "the session showed it wrong" } }),
  ];
  const flags = memoryFlags(memories, new Map(), NOW);
  expect(flags.get(projectFile("a"))).toEqual({ unapproved: false, stale: [], conflicts: [{ with: "b", session: "s1", why: "they disagree" }] });
  expect(flags.get(projectFile("b"))).toEqual({ unapproved: false, stale: [], conflicts: [{ with: "a", from: "a", session: "s1", why: "they disagree" }] });
  expect(marksOf(flags.get(projectFile("c")))).toEqual(["unapproved", "may be stale"]);
  expect(marksOf(flags.get(projectFile("d")))).toEqual(["in conflict"]);
  expect(marksOf(flags.get(projectFile("b")))).toEqual(["in conflict"]);
});

test("hashFiles: a project memory's paths are relative to the project, a user memory's absolute", () => {
  write(join(work, "src", "a.ts"), "a\n");
  const outside = join(root, "elsewhere.txt");
  write(outside, "e\n");
  const hashes = hashFiles([
    memory("p", { files: [{ path: "src/a.ts" }, { path: "src/missing.ts" }] }),
    { id: "u", path: join(home, "memory", "u.md"), layer: "user", source: [], files: [{ path: outside }] },
  ]);
  expect(hashes.get(fileKey(join(work, "src", "a.ts")))).toBe(sha256("a\n"));
  expect(hashes.get(fileKey(join(work, "src", "missing.ts")))).toBeNull();
  expect(hashes.get(fileKey(outside))).toBe(sha256("e\n"));
});

// ------------------------------------------------------------ conflicts

test("a conflict proposal flags the memory once accepted, both memories are recalled in conflict, and verifying clears it", () => {
  fillers();
  write(projectFile("use-bun-1a2b3c"), "---\ndescription: Run the widget tests with bun\ntype: project\napproved: 2026-12-10\nverified: 2026-12-10\n---\nbun test\n");
  write(projectFile("use-npm-4d5e6f"), "---\ndescription: Run the widget tests with npm\ntype: project\napproved: 2026-12-10\nverified: 2026-12-10\n---\nnpm test\n");
  const { drafts, problems } = draftProposals(
    [
      { action: "conflict", id: "use-npm-4d5e6f", with: "use-bun-1a2b3c", why: "one says bun, the other npm" },
      { action: "conflict", id: "use-bun-1a2b3c", why: "this session ran the tests with npm" },
      { action: "conflict", id: "use-bun-1a2b3c" },
      { action: "conflict", id: "use-bun-1a2b3c", with: "nothing-000000", why: "x" },
      { action: "conflict", id: "use-bun-1a2b3c", with: "use-bun-1a2b3c", why: "x" },
    ],
    { cwd: work, sessionId: "s-retro", today: "2026-12-11" },
  );
  expect(problems).toEqual([
    "proposal 3 (conflict) has no why",
    'proposal 4 (conflict) names no other memory a session here has ("nothing-000000")',
    'proposal 5 (conflict) names no other memory a session here has ("use-bun-1a2b3c")',
  ]);
  expect(drafts.map((d) => [d.kind, d.memoryId, d.why])).toEqual([
    ["memory_conflict", "use-npm-4d5e6f", "one says bun, the other npm"],
    ["memory_conflict", "use-bun-1a2b3c", "this session ran the tests with npm"],
  ]);
  const [withOther, withSession] = drafts;
  expect(withOther!.before).toBe(readFileSync(projectFile("use-npm-4d5e6f"), "utf8"));
  expect(withOther!.after).toBe(
    withOther!.before!.replace("---\nnpm test", '---\nnpm test').replace("verified: 2026-12-10\n", 'verified: 2026-12-10\nconflict: {"with":"use-bun-1a2b3c","session":"s-retro","why":"one says bun, the other npm","found":"2026-12-11"}\n'),
  );
  expect(withSession!.after).toContain('conflict: {"session":"s-retro","why":"this session ran the tests with npm","found":"2026-12-11"}');

  // Nothing is flagged until the developer accepts; the acceptance changes nothing else (no approval stamp).
  const session = () => new SessionMemory({ cwd: work, home, recall: true, recallCount: 3 });
  expect(session().selectStartup(NOW).recorded.index.every((ref) => ref.marks === undefined)).toBe(true);
  applyProposal({ ...withOther!, id: "p1", by: "retro" } as Proposal, undefined, { approvedOn: "2026-12-11" });
  const read = parseMemory(readFileSync(projectFile("use-npm-4d5e6f"), "utf8"), { path: projectFile("use-npm-4d5e6f"), layer: "project" });
  expect("memory" in read && read.memory).toMatchObject({ approved: "2026-12-10", conflict: { with: "use-bun-1a2b3c", session: "s-retro" } });

  // Both are listed and recalled in conflict.
  const start = session().selectStartup(NOW);
  expect(start.text).toContain("- use-bun-1a2b3c [project] Run the widget tests with bun (in conflict)");
  expect(start.text).toContain("- use-npm-4d5e6f [project] Run the widget tests with npm (in conflict)");
  const recall = session().recall("run the widget tests with bun or npm", NOW)!;
  expect(recall.memories.map((m) => [m.id, m.marks])).toEqual(
    expect.arrayContaining([
      ["use-bun-1a2b3c", ["in conflict"]],
      ["use-npm-4d5e6f", ["in conflict"]],
    ]),
  );
  expect(recall.text).toMatch(/- use-npm-4d5e6f: Run the widget tests with npm \(score \d+\.\d\d; in conflict\)/);

  // The developer verifies the one that holds: its conflict is cleared, and neither is flagged.
  verifyMemory("project", "use-npm-4d5e6f", work, NOW);
  expect(session().selectStartup(NOW).recorded.index.every((ref) => ref.marks === undefined)).toBe(true);
});

// ------------------------------------------------------------ at recall, and in the retrospective

test("a memory whose file changed is recalled 'may be stale', and the retrospective lists it to reconcile", () => {
  fillers();
  write(join(work, "src", "w.ts"), "one\n");
  write(projectFile("widgets-1a2b3c"), `---\ndescription: Widgets are built in src/w.ts\ntype: project\napproved: 2026-12-10\nverified: 2026-12-10\nfiles: {"src/w.ts": "${sha256("one\n")}"}\n---\nw\n`);
  const session = () => new SessionMemory({ cwd: work, home, recall: true, recallCount: 3 });
  expect(session().selectStartup(NOW).text.endsWith("- widgets-1a2b3c [project] Widgets are built in src/w.ts")).toBe(true);

  write(join(work, "src", "w.ts"), "two\n");
  expect(session().selectStartup(NOW).text).toContain("- widgets-1a2b3c [project] Widgets are built in src/w.ts (may be stale)");
  const recall = session().recall("where are widgets built", NOW)!;
  expect(recall.memories).toEqual([{ id: "widgets-1a2b3c", path: projectFile("widgets-1a2b3c"), hash: expect.any(String), marks: ["may be stale"] }]);

  const text = nearestMemories(work, [], NOW);
  expect(text).toContain("Memories that may be stale, to update, supersede or leave for the developer to verify:\n- widgets-1a2b3c (project, project): Widgets are built in src/w.ts: src/w.ts changed since");
});

test("a conflict named only by a non-match still marks the one memory recalled", () => {
  fillers();
  write(projectFile("active-111111"), "---\ndescription: Quokka validator\ntype: project\napproved: 2026-12-10\n---\nQuokka validation\n");
  const outside = projectFile("other-222222");
  const dispute = { with: "active-111111", session: "s1", why: "Different rule", found: "2026-12-10" };
  write(outside, "---\ndescription: Packaging\ntype: project\nconflict: " + JSON.stringify(dispute) + "\n---\nBuilding\n");
  const recall = () => new SessionMemory({ cwd: work, home, recall: true, recallCount: 1 }).recall("quokka validator", NOW);
  expect(recall()?.memories).toEqual([expect.objectContaining({ id: "active-111111", marks: ["in conflict"] })]);
  write(outside, "---\ndescription: Packaging\ntype: project\nretired: true\nconflict: " + JSON.stringify(dispute) + "\n---\nBuilding\n");
  expect(recall()?.memories[0]?.marks).toBeUndefined();
});

test("tools show current warnings even without recall and stop returning retired or removed recipes", async () => {
  const id = "recipe-111111";
  const script = join(work, "build.ts");
  write(script, "before");
  const header = "---\ndescription: Quokka validator\ntype: project\nfiles: " + JSON.stringify({ "build.ts": sha256("before") }) + "\n";
  write(projectFile(id), header + "---\nFirst recipe\n");
  const session = new SessionMemory({ cwd: work, home, recall: false, recallCount: 0 });
  expect(session.selectStartup().recorded.index[0]?.marks).toEqual(["unapproved"]);
  const read = () => memoryGetTool(session).execute("read", { id });
  const search = () => memorySearchTool(session).execute("search", { query: "quokka" });
  write(script, "after!");
  const first = await read();
  expect(first.content[0]).toMatchObject({ text: expect.stringContaining("unapproved; may be stale") });
  expect(first.details).toMatchObject({ id, marks: ["unapproved", "may be stale"] });
  const list = await search();
  expect(list.content[0]).toMatchObject({ text: expect.stringContaining("unapproved; may be stale") });
  expect(list.details).toMatchObject({ matches: [expect.objectContaining({ id, marks: ["unapproved", "may be stale"] })] });
  write(projectFile(id), header + "---\nCorrected instructions\n");
  expect((await read()).content[0]).toMatchObject({ text: expect.stringContaining("Corrected instructions") });
  write(projectFile(id), header + "retired: true\n---\nCorrected instructions\n");
  await expect(read()).rejects.toThrow("retired");
  expect((await search()).details).toEqual({ matches: [] });
  rmSync(projectFile(id));
  await expect(read()).rejects.toThrow("no memory");
});

test("a same-size edit with the original modified time does not serve the previous decision", () => {
  fillers();
  const id = "recipe-999999";
  const file = projectFile(id);
  const stamp = new Date("2026-01-02T03:04:05Z");
  const change = (word: string) => {
    write(file, "---\ndescription: Quokka validator " + word + "\ntype: project\n---\nRun " + word + "\n");
    utimesSync(file, stamp, stamp);
  };
  const start = () => new SessionMemory({ cwd: work, home, recall: true, recallCount: 1 });
  change("alpha");
  const session = start();
  expect(session.selectStartup().text).toContain("Quokka validator alpha");
  change("bravo");
  // An ordinary message must not resurrect obsolete text. Explicit search
  // discovers the change, even though the size and mtime still match.
  expect(session.recall("quokka validator alpha")?.text ?? "").not.toContain("validator alpha");
  expect(session.search("quokka validator bravo")[0]?.description).toBe("Quokka validator bravo");
  change("delta");
  expect(start().selectStartup().text).toContain("Quokka validator delta");
  change("omega");
  expect(session.get(id)).toMatchObject({ doc: { body: "Run omega" } });
});
