import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryId, parseMemory } from "../src/memory/files.ts";
import { ftsQuery, MemoryIndex, type IndexedDoc } from "../src/memory/index.ts";
import { INDEX_CAP, memoryPromptText, PINNED_CAP, SessionMemory } from "../src/memory/session.ts";

/**
 * The memory index and the parts of a session's memory that need no
 * provider (ticket 09, ADR-0015): run in process against the fixture sets,
 * in a temporary home and project folder. memory.test.ts drives the same
 * through `qm run`.
 */

const FIXTURES = join(import.meta.dir, "fixtures", "memory");
let root: string;
let home: string;
let work: string;
let index: MemoryIndex;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-memory-"));
  home = join(root, "home");
  work = join(root, "work");
  cpSync(join(FIXTURES, "user"), join(home, "memory"), { recursive: true });
  cpSync(join(FIXTURES, "project"), join(work, ".quartermaster", "memory"), { recursive: true });
  index = new MemoryIndex(home);
  index.refresh(work);
});

afterEach(() => {
  index.close();
  rmSync(root, { recursive: true, force: true });
});

const ids = (docs: { id: string }[]) => docs.map((doc) => doc.id);
const userFile = (id: string) => join(home, "memory", `${id}.md`);
const projectFile = (id: string) => join(work, ".quartermaster", "memory", `${id}.md`);
const memoryText = (description: string, fields: Record<string, string> = {}, body = "Body.") =>
  `---\ndescription: ${description}\ntype: ${fields.type ?? "user"}\n${Object.entries(fields)
    .filter(([key]) => key !== "type")
    .map(([key, value]) => `${key}: ${value}\n`)
    .join("")}---\n${body}\n`;
/** A `memory_get` call and its result, as a record holds them. */
const get = (callId: string, id: string, time: string, isError: boolean) => [
  { time, type: "tool_call", toolCallId: callId, name: "memory_get", arguments: { id } },
  { time, type: "tool_result", message: { role: "toolResult", toolCallId: callId, toolName: "memory_get", content: [], isError } },
];
/** A session record holding a session_start and the given events, as the index reads records. */
function record(name: string, cwd: string, events: Record<string, unknown>[]) {
  const lines = [{ seq: 0, time: new Date().toISOString(), type: "session_start", sessionId: name, cwd }, ...events.map((e, i) => ({ seq: i + 1, ...e }))];
  mkdirSync(join(home, "sessions"), { recursive: true });
  writeFileSync(join(home, "sessions", `${name}.jsonl`), lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
}

// ------------------------------------------------------------ files

test("a memory's id is a slug of its description and a short hash; bad frontmatter is named", () => {
  expect(memoryId("Prefers Bun over Node for scripts!")).toMatch(/^prefers-bun-over-node-for-scripts-[0-9a-f]{6}$/);
  expect(memoryId("Prefers Bun over Node for scripts!")).toBe(memoryId("Prefers Bun over Node for scripts!"));
  const where = { path: "x.md", layer: "user" as const };
  expect(parseMemory("no frontmatter", where)).toEqual({ problem: "has no frontmatter (a block between --- lines at the top)" });
  expect(parseMemory("---\ntype: user\n---\n", where)).toEqual({ problem: 'has no "description"' });
  expect(parseMemory("---\ndescription: d\ntype: user\nexpires: soon\n---\n", where)).toEqual({ problem: 'has a "expires" that is not a date (YYYY-MM-DD)' });
  expect(parseMemory("---\ndescription: d\ntype: user\npinned: yes please\n---\n", where)).toEqual({ problem: 'has a "pinned" that is not true or false' });
  const ok = parseMemory(memoryText("A fact", { tags: "[a, b]", expires: "2027-01-01" }, "Text."), where);
  expect(ok).toMatchObject({ memory: { id: "x", description: "A fact", type: "user", pinned: false, tags: ["a", "b"], expires: "2027-01-01", body: "Text." } });
});

// ------------------------------------------------------------ the index

test("the index is built from the files: superseded, expired and bad files are left out of the list, the search and memory_get", () => {
  expect(ids(index.listed(work))).toEqual([
    "fake-provider-is-the-only-seam-1d2e3f",
    "frozen-lockfile-in-a-fresh-worktree-4a5b6c",
    "quartermaster-is-a-bun-coding-agent-c1c2c3",
    "session-records-are-jsonl-7d8e9f",
    "answers-in-british-english-b2e4f6",
    "prefers-bun-for-scripts-and-tests-3f1a2b",
    "windows-paths-in-shell-commands-7c9d01",
  ]);
  expect(ids(index.search("npm package installs", { cwd: work }))).not.toContain("uses-npm-for-installs-0a0b0c");
  expect(ids(index.search("release freeze deploy pipeline", { cwd: work }))).toEqual([]);
  expect(index.get("uses-npm-for-installs-0a0b0c", work)).toMatchObject({ why: "superseded", gone: { supersededBy: "prefers-bun-for-scripts-and-tests-3f1a2b" } });
  expect(index.get("release-freeze-until-january-e5e6e7", work)).toMatchObject({ why: "expired" });
  expect(index.get("opinion-with-a-bad-type-999999", work)).toBeUndefined();
  // Before it expired, the release freeze was there.
  expect(ids(index.search("release freeze", { cwd: work, now: new Date(2026, 0, 31) }))).toEqual(["release-freeze-until-january-e5e6e7"]);
  // A project's memories are found only in that project.
  const elsewhere = join(root, "elsewhere");
  index.refresh(elsewhere);
  expect(ids(index.listed(elsewhere))).toEqual(["answers-in-british-english-b2e4f6", "prefers-bun-for-scripts-and-tests-3f1a2b", "windows-paths-in-shell-commands-7c9d01"]);
});

test("a refresh picks up an edited file, a new one and a removed one, and rereads nothing unchanged", () => {
  const bun = userFile("prefers-bun-for-scripts-and-tests-3f1a2b");
  writeFileSync(bun, readFileSync(bun, "utf8").replace("Prefers Bun over Node", "Prefers Deno over Node"));
  writeFileSync(projectFile("uses-tabs-aaaaaa"), memoryText("Indents with tabs in the Makefile", { type: "project" }));
  unlinkSync(projectFile("session-records-are-jsonl-7d8e9f"));
  // A file touched but not changed is not read again; its content is still right.
  const windows = userFile("windows-paths-in-shell-commands-7c9d01");
  utimesSync(windows, new Date(), new Date(Date.now() + 5000));
  index.refresh(work);

  expect(ids(index.search("deno", { cwd: work }))).toEqual(["prefers-bun-for-scripts-and-tests-3f1a2b"]);
  expect(index.get("prefers-bun-for-scripts-and-tests-3f1a2b", work)).toMatchObject({ doc: { description: "Prefers Deno over Node for scripts and tests" } });
  expect(ids(index.search("tabs makefile", { cwd: work }))).toEqual(["uses-tabs-aaaaaa"]);
  expect(ids(index.search("session records jsonl", { cwd: work }))).toEqual([]);
  expect(ids(index.search("windows paths", { cwd: work }))).toEqual(["windows-paths-in-shell-commands-7c9d01"]);

  // A memory superseded since is left out from the next refresh.
  writeFileSync(windows, readFileSync(windows, "utf8").replace("type: feedback", "type: feedback\nsupersededBy: something-newer-000000"));
  index.refresh(work);
  expect(ids(index.search("windows paths", { cwd: work }))).toEqual([]);
});

test("ranking: description outweighs body, rarer words outweigh common ones, and strength nudges a tie", () => {
  // The best match for each question, and only the clear ones.
  expect(ids(index.search("windows shell paths", { cwd: work }))).toEqual(["windows-paths-in-shell-commands-7c9d01"]);
  expect(ids(index.search("where are session records kept", { cwd: work }))).toEqual(["session-records-are-jsonl-7d8e9f"]);
  expect(ids(index.search("the fake provider in tests", { cwd: work }))[0]).toBe("fake-provider-is-the-only-seam-1d2e3f");
  expect(index.search("hello there", { cwd: work })).toEqual([]);
  expect(ftsQuery("is it the a an?")).toBeUndefined();

  // The same word in a description ranks above it in a body.
  writeFileSync(userFile("in-description-111111"), memoryText("Kestrel builds are slow", {}, "Nothing else."));
  writeFileSync(userFile("in-body-222222"), memoryText("Something about builds", {}, "Kestrel is slow."));
  index.refresh(work);
  expect(ids(index.search("kestrel", { cwd: work }))).toEqual(["in-description-111111", "in-body-222222"]);

  // Two memories that match equally: the one recalled and read more in the last 90 days ranks first.
  writeFileSync(userFile("twin-a-333333"), memoryText("Gizmo twin fact", {}, "Same."));
  writeFileSync(userFile("twin-b-444444"), memoryText("Gizmo twin fact", {}, "Same."));
  index.refresh(work);
  expect(ids(index.search("gizmo", { cwd: work }))).toEqual(["twin-a-333333", "twin-b-444444"]);
  const recent = new Date().toISOString();
  const old = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
  record("20261201-000000-aaaaaa", work, [
    { time: recent, type: "user_message", by: "memory", memories: [{ id: "twin-b-444444", path: "p", hash: "h" }] },
    ...get("b1", "twin-b-444444", recent, false),
    // A read that failed does not count.
    ...get("a0", "twin-a-333333", recent, true),
    // Uses older than 90 days do not count.
    ...get("a1", "twin-a-333333", old, false),
    ...get("a2", "twin-a-333333", old, false),
  ]);
  index.refresh(work);
  const [first, second] = index.search("gizmo", { cwd: work });
  expect([first!.id, first!.strength, second!.id, second!.strength]).toEqual(["twin-b-444444", 2, "twin-a-333333", 0]);
  expect(first!.score).toBeGreaterThan(second!.score);
  // Strength orders the start index too, after the project's memories.
  expect(ids(index.listed(work)).slice(4, 6)).toEqual(["twin-b-444444", "answers-in-british-english-b2e4f6"]);
});

test("Handoffs are indexed from session records as their own kind, for sessions in the same folder", () => {
  record("20261202-000000-bbbbbb", work, [{ time: new Date().toISOString(), type: "handoff", text: "Goal: port the quokka parser.\n\nNext steps: quokka tests." }]);
  record("20261202-000000-cccccc", join(root, "other"), [{ time: new Date().toISOString(), type: "handoff", text: "Goal: quokka elsewhere." }]);
  index.refresh(work);
  expect(ids(index.search("quokka parser", { cwd: work, kind: "handoff" }))).toEqual(["handoff-20261202-000000-bbbbbb"]);
  expect(index.search("quokka parser", { cwd: work })).toEqual([]);
  expect(index.get("handoff-20261202-000000-bbbbbb", work)).toMatchObject({ doc: { kind: "handoff", body: "Goal: port the quokka parser.\n\nNext steps: quokka tests." } });
  // Recall searches memories only, so a Handoff is never recalled.
  const memory = new SessionMemory({ cwd: work, home, recall: true, recallCount: 3 });
  expect(memory.recall("port the quokka parser")).toBeUndefined();
});

// ------------------------------------------------------------ {{memory}}

const doc = (id: string, fields: Partial<IndexedDoc> = {}): IndexedDoc => ({
  kind: "memory",
  id,
  path: `/m/${id}.md`,
  hash: `sha256:${id}`,
  layer: "user",
  type: "user",
  description: `Description of ${id}`,
  pinned: false,
  tags: [],
  body: "",
  source: [],
  files: [],
  strength: 0,
  ...fields,
});

test("{{memory}} caps the index lines at 4 KB and the pinned bodies at 1 KB, leaving out whole entries", () => {
  const long = "x".repeat(90);
  const docs = Array.from({ length: 80 }, (_, i) =>
    doc(`memory-${String(i).padStart(2, "0")}`, { description: `${long} ${i}`, ...(i < 4 ? { pinned: true, body: "b".repeat(i === 1 ? 900 : 300) } : {}) }),
  );
  const { text, recorded } = memoryPromptText(docs);
  const [indexPart, pinnedPart] = text.split("\n\nPinned memories:\n\n");
  const lines = indexPart!.split("\n").slice(1);
  const listed = lines.filter((line) => !line.startsWith("- ("));
  expect(Buffer.byteLength(listed.map((line) => line + "\n").join(""))).toBeLessThanOrEqual(INDEX_CAP);
  expect(listed.length).toBe(recorded.index.length);
  expect(listed.length).toBeLessThan(80);
  expect(lines.at(-1)).toBe(`- (${80 - listed.length} more not listed: find them with memory_search)`);
  // Pinned: the 900-byte body does not fit after the first, and is left out whole; the smaller ones after it fit.
  expect(recorded.pinned.map((m) => m.id)).toEqual(["memory-00", "memory-02", "memory-03"]);
  expect(Buffer.byteLength(pinnedPart!)).toBeLessThanOrEqual(PINNED_CAP);
  expect(pinnedPart).not.toContain("memory-01:");
});

test("a continued session has seen what its record shows: pinned at start, recalled and fetched", () => {
  const memory = new SessionMemory({
    cwd: work,
    home,
    recall: true,
    recallCount: 3,
    earlier: [
      { seq: 0, time: "", type: "session_start", memory: { index: [], pinned: [{ id: "windows-paths-in-shell-commands-7c9d01", path: "", hash: "" }] } },
      { seq: 1, time: "", type: "user_message", by: "memory", memories: [{ id: "frozen-lockfile-in-a-fresh-worktree-4a5b6c", path: "", hash: "" }] },
      ...get("c1", "fake-provider-is-the-only-seam-1d2e3f", "", false).map((e, i) => ({ seq: 2 + i, ...e })),
      // A read that failed has not seen it.
      ...get("c2", "prefers-bun-for-scripts-and-tests-3f1a2b", "", true).map((e, i) => ({ seq: 4 + i, ...e })),
    ],
  });
  expect(memory.recall("windows shell paths")).toBeUndefined();
  expect(memory.recall("the fake provider in tests")).toBeUndefined();
  expect(memory.recall("how do I run the tests with bun")?.memories.map((m) => m.id)).toEqual(["prefers-bun-for-scripts-and-tests-3f1a2b"]);
});

test("upgrading the memory index preserves Handoffs, usage counts and existing decisions before refresh", () => {
  const id = "windows-paths-in-shell-commands-7c9d01";
  const time = new Date().toISOString();
  const sessionId = "20261202-000000-aaaaaa";
  record(sessionId, work, [...get("call", id, time, false), { time, type: "handoff", text: "Preserve the quokka." }]);
  index.refresh(work);
  const previous = index.listed(work);
  expect(previous.find((doc) => doc.id === id)?.strength).toBe(1);
  index.close();
  const old = new Database(join(home, "index.db"));
  try {
    old.run("ALTER TABLE docs DROP COLUMN ctime");
    old.run("PRAGMA user_version = 2");
  } finally {
    old.close();
  }
  index = new MemoryIndex(home);
  expect(index.listed(work)).toEqual(previous);
  expect(index.get("handoff-" + sessionId, work)).toMatchObject({ doc: { body: "Preserve the quokka." } });
  record("20261202-000000-bbbbbb", work, get("next", id, time, false));
  const session = new SessionMemory({ cwd: work, home, recall: true, recallCount: 2 });
  expect(index.uses().get(id)).toHaveLength(2);
  record("20261202-000000-cccccc", work, get("later", id, time, false));
  expect(session.search("windows shell paths")[0]?.id).toBe(id);
  expect(session.get(id)).toMatchObject({ doc: { strength: 2 } });
  expect(index.uses().get(id)).toHaveLength(2);
  index.refresh(work);
  expect(index.uses().get(id)).toHaveLength(3);
});

test("a record that grew is read only in what it appended; one rewritten is read again from its start", () => {
  const id = "windows-paths-in-shell-commands-7c9d01";
  const time = new Date().toISOString();
  const name = "20261203-000000-dddddd";
  const path = join(home, "sessions", `${name}.jsonl`);
  // A memory_get whose result comes in a later append still counts, once.
  record(name, work, [get("a", id, time, false)[0]!]);
  index.refresh(work);
  expect(index.uses().get(id)).toBeUndefined();
  appendFileSync(path, JSON.stringify({ seq: 2, ...get("a", id, time, false)[1] }) + "\n" + '{"seq":3,"time":"' + time + '","type":"hand');
  index.refresh(work);
  expect(index.uses().get(id)).toHaveLength(1);
  // The Handoff on the unfinished line is read once the line is finished.
  appendFileSync(path, 'off","text":"Keep the wombat."}\n');
  index.refresh(work);
  expect(index.get("handoff-" + name, work)).toMatchObject({ doc: { body: "Keep the wombat." } });
  expect(index.uses().get(id)).toHaveLength(1);
  // Rewritten with another start: what was indexed from it is replaced.
  writeFileSync(path, JSON.stringify({ seq: 0, time, type: "session_start", sessionId: name, cwd: work, note: "rewritten, longer than before" }) + "\n" +
    get("b", id, time, false).map((e, i) => JSON.stringify({ seq: i + 1, ...e })).join("\n") + "\n" +
    get("c", id, time, false).map((e, i) => JSON.stringify({ seq: i + 3, ...e })).join("\n") + "\n");
  index.refresh(work);
  expect(index.uses().get(id)).toHaveLength(2);
  expect(index.get("handoff-" + name, work)).toBeUndefined();
});

test("an index from before record offsets were kept reads each changed record once more from its start", () => {
  const id = "windows-paths-in-shell-commands-7c9d01";
  const time = new Date().toISOString();
  const name = "20261203-000000-eeeeee";
  record(name, work, get("a", id, time, false));
  index.refresh(work);
  expect(index.uses().get(id)).toHaveLength(1);
  index.close();
  const old = new Database(join(home, "index.db"));
  try {
    for (const column of ["offset", "head", "session_id", "cwd", "gets"]) old.run(`ALTER TABLE records DROP COLUMN ${column}`);
    old.run("PRAGMA user_version = 3");
  } finally {
    old.close();
  }
  index = new MemoryIndex(home);
  expect(index.uses().get(id)).toHaveLength(1);
  appendFileSync(join(home, "sessions", `${name}.jsonl`), get("b", id, time, false).map((e, i) => JSON.stringify({ seq: i + 3, ...e })).join("\n") + "\n");
  index.refresh(work);
  expect(index.uses().get(id)).toHaveLength(2);
});
