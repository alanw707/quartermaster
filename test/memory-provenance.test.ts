import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approveMemory, editMemory, memoryFileText, readMemory, retireMemory, supersedeMemory, verifyMemory } from "../src/memory/edit.ts";
import { parseMemory, withFrontmatter } from "../src/memory/files.ts";
import { MemoryIndex } from "../src/memory/index.ts";
import { MARKS_NOTE, memoryPromptText, recallText, SessionMemory } from "../src/memory/session.ts";
import { memoryGetTool } from "../src/tools/memory.ts";
import { applyProposal, draftProposals, type Proposal } from "../src/proposals.ts";
import { sha256 } from "../src/requests.ts";

/**
 * Memory provenance (milestone thirteen, ticket 01): the frontmatter fields
 * `source`, `approved`, `verified`, `retired`, `files` and `conflict`; the
 * index carrying them; the marks a memory is listed and recalled with, recorded
 * with it; which sessions a memory reached; and the writers that stamp them
 * (an accepted proposal, the Memory tab's edit, approve, verify and retire).
 * In process, in a temporary home (QM_HOME) and project folder.
 */

let root: string;
let home: string;
let work: string;
const savedHome = process.env.QM_HOME;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-provenance-"));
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
const parse = (text: string, layer: "user" | "project" = "project") => parseMemory(text, { path: projectFile("m"), layer });

// ------------------------------------------------------------ frontmatter

test("the provenance fields are read from the frontmatter; an older fromSession is read as a source", () => {
  const read = parse(
    [
      "---",
      "description: Run the tests with bun",
      "type: project",
      "created: 2026-11-01",
      "fromSession: 20261101-000000-aaaaaa",
      'source: ["20261105-000000-bbbbbb"]',
      "approved: 2026-11-02",
      "verified: 2026-12-01",
      'files: {"src/runner.ts": "sha256:abc", "package.json": null}',
      'conflict: {"with": "use-npm-0a0b0c", "session": "20261210-000000-cccccc", "why": "the session ran npm", "found": "2026-12-10"}',
      "---",
      "Body.",
    ].join("\n"),
  );
  expect("memory" in read).toBe(true);
  if (!("memory" in read)) return;
  expect(read.memory).toMatchObject({
    source: ["20261101-000000-aaaaaa", "20261105-000000-bbbbbb"],
    approved: "2026-11-02",
    verified: "2026-12-01",
    files: [{ path: "src/runner.ts", hash: "sha256:abc" }, { path: "package.json" }],
    conflict: { with: "use-npm-0a0b0c", session: "20261210-000000-cccccc", why: "the session ran npm", found: "2026-12-10" },
  });
  expect(read.memory.retired).toBeUndefined();

  // A list of paths names files without hashes; retired is true or false.
  const listed = parse("---\ndescription: D\ntype: user\nfiles: [a.ts, b/c.ts]\nretired: true\n---\nB\n");
  expect("memory" in listed && listed.memory).toMatchObject({ files: [{ path: "a.ts" }, { path: "b/c.ts" }], retired: true, source: [] });

  // Each field that cannot be used is named.
  expect(parse("---\ndescription: D\ntype: user\napproved: yesterday\n---\nB\n")).toEqual({ problem: `has a "approved" that is not a date (YYYY-MM-DD)` });
  expect(parse("---\ndescription: D\ntype: user\nverified: 12\n---\nB\n")).toEqual({ problem: `has a "verified" that is not a date (YYYY-MM-DD)` });
  expect(parse("---\ndescription: D\ntype: user\nretired: maybe\n---\nB\n")).toEqual({ problem: `has a "retired" that is not true or false` });
  expect(parse("---\ndescription: D\ntype: user\nsource: {a: 1}\n---\nB\n")).toEqual({ problem: `has a "source" that is not a list of session ids` });
  expect(parse("---\ndescription: D\ntype: user\nfiles: 3\n---\nB\n")).toEqual({ problem: `has "files" that are not a list of paths or a map of paths to hashes` });
  expect(parse("---\ndescription: D\ntype: user\nconflict: {with: x}\n---\nB\n")).toEqual({ problem: `has a "conflict" that is not a set of fields with a "why"` });
});

test("withFrontmatter sets and removes top-level fields, block values included, and keeps the rest as written", () => {
  const text = "---\ndescription: D\ntype: user\nfiles:\n  a.ts: sha256:1\n  b.ts: sha256:2\ntags: [x]\n---\nBody\n";
  expect(withFrontmatter(text, { approved: "2026-12-11", files: undefined })).toBe('---\ndescription: D\ntype: user\ntags: [x]\napproved: "2026-12-11"\n---\nBody\n');
  expect(withFrontmatter(text, { files: { "c.ts": null } })).toBe('---\ndescription: D\ntype: user\ntags: [x]\nfiles: {"c.ts":null}\n---\nBody\n');
  expect(() => withFrontmatter("no frontmatter", { approved: "x" })).toThrow();
});

test("the Memory tab's writer keeps the provenance fields, and reads back what it wrote", () => {
  const memory = {
    description: "Run the tests with bun",
    type: "project" as const,
    pinned: false,
    tags: [],
    created: "2026-11-01",
    source: ["20261101-000000-aaaaaa"],
    approved: "2026-11-02",
    verified: "2026-12-01",
    files: [{ path: "src/runner.ts", hash: "sha256:abc" }, { path: "notes.md" }],
    conflict: { with: "other-1a2b3c", why: "they disagree" },
    retired: true,
    body: "Body.",
  };
  const text = memoryFileText(memory);
  expect(text).toBe(
    [
      "---",
      "description: Run the tests with bun",
      "type: project",
      "created: 2026-11-01",
      "source: [20261101-000000-aaaaaa]",
      "approved: 2026-11-02",
      "verified: 2026-12-01",
      'files: {"src/runner.ts":"sha256:abc","notes.md":null}',
      'conflict: {"with":"other-1a2b3c","why":"they disagree"}',
      "retired: true",
      "---",
      "Body.",
      "",
    ].join("\n"),
  );
  const read = parse(text);
  expect("memory" in read && read.memory).toMatchObject({ ...memory, body: "Body." });
});

// ------------------------------------------------------------ the index

test("the index carries the provenance; a retired memory leaves the list and the search, memory_get says it is retired, and it stays on disk", async () => {
  write(projectFile("bun-tests-111111"), '---\ndescription: Run the widget tests with bun\ntype: project\nsource: ["s1"]\napproved: 2026-12-01\nverified: 2026-12-05\nfiles: {"src/w.ts": "sha256:1"}\n---\nbun test\n');
  write(projectFile("old-widget-222222"), "---\ndescription: The widget tests use jest\ntype: project\nretired: true\n---\njest\n");
  const index = new MemoryIndex(home);
  try {
    index.refresh(work);
    const listed = index.listed(work);
    expect(listed.map((doc) => doc.id)).toEqual(["bun-tests-111111"]);
    expect(listed[0]).toMatchObject({ source: ["s1"], approved: "2026-12-01", verified: "2026-12-05", files: [{ path: "src/w.ts", hash: "sha256:1" }] });
    expect(index.search("widget tests", { cwd: work }).map((m) => m.id)).toEqual(["bun-tests-111111"]);
    // memory_get finds it, to say it is retired rather than missing.
    expect(index.get("old-widget-222222", work)).toMatchObject({ why: "retired", gone: { id: "old-widget-222222" } });
    const tool = memoryGetTool({ get: (id: string) => index.get(id, work) } as any);
    await expect(tool.execute("t", { id: "old-widget-222222" } as any)).rejects.toThrow("Memory old-widget-222222 is retired: it is kept on disk but no longer recalled.");
  } finally {
    index.close();
  }
  expect(readFileSync(projectFile("old-widget-222222"), "utf8")).toContain("retired: true");
});

test("which sessions a memory reached, and how, is read from the session records", () => {
  write(projectFile("bun-tests-111111"), "---\ndescription: Run the widget tests with bun\ntype: project\n---\nbun test\n");
  const records = join(home, "sessions");
  mkdirSync(records, { recursive: true });
  const lines = (sessionId: string, events: object[]) =>
    [{ seq: 0, time: "2026-12-01T00:00:00Z", type: "session_start", sessionId, cwd: work }, ...events.map((e, i) => ({ seq: i + 1, ...e }))].map((e) => JSON.stringify(e)).join("\n") + "\n";
  writeFileSync(
    join(records, "s-recall.jsonl"),
    lines("s-recall", [{ time: "2026-12-02T00:00:00Z", type: "user_message", by: "memory", memories: [{ id: "bun-tests-111111", path: "x", hash: "y", marks: ["unapproved"] }] }]),
  );
  writeFileSync(
    join(records, "s-get.jsonl"),
    lines("s-get", [
      { time: "2026-12-03T00:00:00Z", type: "tool_call", toolCallId: "c1", name: "memory_get", arguments: { id: "bun-tests-111111" } },
      { time: "2026-12-03T00:00:01Z", type: "tool_result", message: { toolCallId: "c1", toolName: "memory_get", isError: false } },
    ]),
  );
  const index = new MemoryIndex(home);
  try {
    index.refresh(work);
    expect(index.uses().get("bun-tests-111111")).toEqual([
      { sessionId: "s-recall", time: "2026-12-02T00:00:00Z", how: "recall" },
      { sessionId: "s-get", time: "2026-12-03T00:00:00Z", how: "get" },
    ]);
  } finally {
    index.close();
  }
});

// ------------------------------------------------------------ marks

test("{{memory}} and a recall note mark unapproved, stale and conflicting memories, and record the marks", () => {
  const now = new Date(2026, 11, 11);
  write(join(work, "src", "w.ts"), "export const w = 2;\n");
  const hashNow = sha256(readFileSync(join(work, "src", "w.ts")));
  write(projectFile("approved-fresh-111111"), `---\ndescription: Widgets are fresh\ntype: project\napproved: 2026-12-10\nverified: 2026-12-10\nfiles: {"src/w.ts": "${hashNow}"}\n---\nw\n`);
  write(projectFile("unapproved-222222"), "---\ndescription: Widgets need no approval\ntype: project\ncreated: 2026-12-10\n---\nw\n");
  write(projectFile("old-333333"), "---\ndescription: Widgets were checked long ago\ntype: project\napproved: 2026-10-01\nverified: 2026-10-01\n---\nw\n");
  write(projectFile("changed-444444"), `---\ndescription: Widgets file changed\ntype: project\napproved: 2026-12-10\nverified: 2026-12-10\nfiles: {"src/w.ts": "sha256:old"}\n---\nw\n`);
  write(projectFile("conflict-555555"), '---\ndescription: Widgets disagree\ntype: project\napproved: 2026-12-10\nverified: 2026-12-10\nconflict: {"with": "approved-fresh-111111", "why": "they disagree"}\n---\nw\n');

  const index = new MemoryIndex(home);
  let docs;
  try {
    index.refresh(work);
    docs = index.listed(work, now);
  } finally {
    index.close();
  }
  const memory = new SessionMemory({ cwd: work, home, recall: true, recallCount: 5 });
  const start = memory.selectStartup(now);
  const lines = start.text.split("\n");
  expect(lines[1]).toBe(MARKS_NOTE);
  expect(lines.slice(2)).toEqual([
    "- approved-fresh-111111 [project] Widgets are fresh (in conflict)",
    "- changed-444444 [project] Widgets file changed (may be stale)",
    "- conflict-555555 [project] Widgets disagree (in conflict)",
    "- old-333333 [project] Widgets were checked long ago (may be stale)",
    "- unapproved-222222 [project] Widgets need no approval (unapproved)",
  ]);
  // session_start records each memory's marks with it.
  expect(start.recorded.index.map((ref) => [ref.id, ref.marks])).toEqual([
    ["approved-fresh-111111", ["in conflict"]],
    ["changed-444444", ["may be stale"]],
    ["conflict-555555", ["in conflict"]],
    ["old-333333", ["may be stale"]],
    ["unapproved-222222", ["unapproved"]],
  ]);

  // A recall note marks them after the score, and the recorded memories carry the marks.
  const recall = memory.recall("widgets need approval", now)!;
  expect(recall.text.split("\n")[1]).toMatch(/^- unapproved-222222: Widgets need no approval \(score \d+\.\d\d; unapproved\)$/);
  expect(recall.memories.find((m) => m.id === "unapproved-222222")!.marks).toEqual(["unapproved"]);

  // Without marks, the text is as before milestone thirteen.
  expect(memoryPromptText(docs!.filter((doc) => doc.id === "approved-fresh-111111")).text).not.toContain(MARKS_NOTE);
  expect(recallText([{ ...docs![0]!, relevance: 2, score: 2 }])).toBe(
    "Memories that may bear on the next message (read one whole with memory_get):\n- approved-fresh-111111: Widgets are fresh (score 2.00)",
  );
});

// ------------------------------------------------------------ writers

test("a retrospective's proposals carry the session as source and the files hashed; the developer's acceptance only stamps approved", () => {
  write(join(work, "src", "w.ts"), "export const w = 1;\n");
  write(projectFile("use-bun-1a2b3c"), '---\ndescription: "Run the widget tests with bun"\ntype: "project"\nsource: ["s-old"]\napproved: "2026-11-01"\n---\n\nbun test\n');
  const { drafts, problems } = draftProposals(
    [
      { action: "add", layer: "project", type: "project", description: "Widgets live in src/w.ts", body: "See src/w.ts.", files: ["src/w.ts", "missing.ts"] },
      { action: "update", id: "use-bun-1a2b3c", body: "bun test --bail", files: ["src/w.ts"] },
    ],
    { cwd: work, sessionId: "s-new", today: "2026-12-11" },
  );
  expect(problems).toEqual([]);
  const [add, update] = drafts;
  const hash = sha256(readFileSync(join(work, "src", "w.ts")));
  expect(add!.after).toContain('source: ["s-new"]');
  expect(add!.after).toContain(`files: {"src/w.ts":"${hash}","missing.ts":null}`);
  // An update adds the session to its sources and drops the old approval: the developer approves the new text.
  expect(update!.after).toContain('source: ["s-old", "s-new"]');
  expect(update!.after).not.toContain("approved");

  const proposal = { ...add!, id: "p1", by: "retro" } as Proposal;
  const written = applyProposal(proposal, undefined, { approvedOn: "2026-12-11" });
  const text = readFileSync(add!.target, "utf8");
  expect(written).toEqual([{ path: add!.target, hash: sha256(text) }]);
  const read = parseMemory(text, { path: add!.target, layer: "project" });
  expect("memory" in read && read.memory).toMatchObject({ source: ["s-new"], approved: "2026-12-11" });
  expect(text).not.toContain("verified:");

  // Applied without the developer (retro.autoApply): not approved.
  const auto = { ...update!, id: "p2", by: "retro" } as Proposal;
  applyProposal(auto);
  expect(readFileSync(projectFile("use-bun-1a2b3c"), "utf8")).not.toContain("approved");
});

test("the Memory tab: an edit of what a memory says approves and verifies it; approve, verify and retire change only their fields", () => {
  write(join(work, "src", "w.ts"), "one\n");
  write(projectFile("widgets-1a2b3c"), '---\ndescription: Widgets\ntype: project\nsource: [s1]\nfiles: {"src/w.ts": "sha256:old"}\nconflict: {"with": "x", "why": "w"}\nmine: kept\n---\nBody\n');
  const now = new Date(2026, 11, 11);

  // A pin changes nothing else.
  expect(editMemory("project", "widgets-1a2b3c", { pinned: true }, work, now)).toMatchObject({ pinned: true, files: [{ path: "src/w.ts", hash: "sha256:old" }], conflict: { with: "x" } });
  expect(readMemory("project", "widgets-1a2b3c", work).approved).toBeUndefined();

  const approved = approveMemory("project", "widgets-1a2b3c", work, now);
  expect(approved).toMatchObject({ approved: "2026-12-11", conflict: { with: "x" } });
  expect(approved.verified).toBeUndefined();

  // Verify: today, the files hashed as they are now, the conflict cleared; fields Quartermaster does not know are kept.
  const verified = verifyMemory("project", "widgets-1a2b3c", work, new Date(2026, 11, 12));
  expect(verified).toMatchObject({ approved: "2026-12-11", verified: "2026-12-12", files: [{ path: "src/w.ts", hash: sha256("one\n") }], source: ["s1"] });
  expect(verified.conflict).toBeUndefined();
  expect(readFileSync(verified.path, "utf8")).toContain('mine: "kept"');

  // An edit of the text, with new files: verified that day.
  write(join(work, "src", "v.ts"), "two\n");
  const edited = editMemory("project", "widgets-1a2b3c", { body: "New body", files: ["src/v.ts"] }, work, new Date(2026, 11, 13));
  expect(edited).toMatchObject({ verified: "2026-12-13", files: [{ path: "src/v.ts", hash: sha256("two\n") }], body: "New body" });

  // Supersede: the new memory keeps the sources, approved and verified today.
  const { memory } = supersedeMemory("project", "widgets-1a2b3c", { description: "Widgets, again" }, work, new Date(2026, 11, 14));
  expect(memory).toMatchObject({ source: ["s1"], approved: "2026-12-11", verified: "2026-12-14", created: "2026-12-14" });

  // Retire, and bring back.
  expect(retireMemory("project", memory.id, work).retired).toBe(true);
  expect(retireMemory("project", memory.id, work, false).retired).toBeUndefined();
});
