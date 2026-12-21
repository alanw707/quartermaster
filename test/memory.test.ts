import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type SessionEvent } from "../src/record.ts";
import { rebuildRequest, requestEvents, sha256 } from "../src/requests.ts";
import { inspectRequest } from "../src/inspect.ts";
import { contextReport } from "../src/context-report.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import { MemoryIndex } from "../src/memory/index.ts";
import { MARKS_NOTE, RECALL_THRESHOLD } from "../src/memory/session.ts";
import { readMemoryFile } from "../src/memory/files.ts";
import { hashFiles, marksOf, memoryFlags } from "../src/memory/provenance.ts";

/**
 * Memory (milestone five, ticket 09, ADR-0015) through `qm run` over pipes
 * against the fake provider: `{{memory}}` in the first request, Memory Recall
 * notes before developer messages, `memory_search` and `memory_get`, and
 * `qm memory reindex`. The fixture sets in `test/fixtures/memory/` are copied
 * into the sandbox's home (the user's) and work folder (the project's).
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
const FIXTURES = join(import.meta.dir, "fixtures", "memory");

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  box.cleanup();
});

const userDir = () => join(box.home, "memory");
const projectDir = () => join(box.work, ".quartermaster", "memory");
function copyFixtures() {
  cpSync(join(FIXTURES, "user"), userDir(), { recursive: true });
  cpSync(join(FIXTURES, "project"), projectDir(), { recursive: true });
}
const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const start = (events: SessionEvent[]) => events.find((e) => e.type === "session_start") as any;
/** The records in the order their sessions started: ids sort by the second only, and these sessions start within one. */
const records = () => box.records().sort((a, b) => String(start(a).time).localeCompare(String(start(b).time)));
const systemOf = (request: { json: any }) => request.json.system.map((block: any) => block.text).join("");
const textOf = (content: any) => (typeof content === "string" ? content : content.map((part: any) => part.text ?? "").join(""));
const userMessages = (events: SessionEvent[]) => events.filter((e) => e.type === "user_message") as any[];
const recallNotes = (events: SessionEvent[]) => userMessages(events).filter((e) => e.by === "memory");
const ref = (layer: "user" | "project", id: string) => {
  const path = join(layer === "user" ? userDir() : projectDir(), `${id}.md`);
  const marks = marksFor(layer, id);
  return { id, path, hash: sha256(readFileSync(path)), ...(marks.length > 0 ? { marks } : {}) };
};
/**
 * The marks a fixture memory is listed and recalled with (milestone thirteen): the fixtures are
 * unapproved, and those created over 30 days before today may be stale, so they are worked out as
 * the session works them out, today.
 */
function marksFor(layer: "user" | "project", id: string): string[] {
  const read = readMemoryFile(join(layer === "user" ? userDir() : projectDir(), `${id}.md`), layer);
  if (!("memory" in read)) throw new Error(read.problem);
  return marksOf(memoryFlags([read.memory], hashFiles([read.memory]), new Date()).get(read.memory.path));
}
/** A line's marks, as `{{memory}}` writes them after the description. */
const marked = (layer: "user" | "project", id: string, before = "") => {
  const marks = marksFor(layer, id);
  return marks.length > 0 ? ` (${before}${marks.join("; ")})` : before ? ` (${before.replace(/; $/, "")})` : "";
};

/**
 * Both checks every record must pass (ADR-0003, ADR-0013): each request
 * rebuilt from the record matches the hash of the bytes sent, and the
 * per-message rebuild check: each request's messages follow from the record's
 * message events, one by one. (The sandbox runs them again at cleanup.)
 */
function expectRecordPassesBothChecks(events: SessionEvent[]) {
  expect(requestEvents(events).length).toBeGreaterThan(0);
  expect(checkRecord(events)).toEqual([]);
}

// ------------------------------------------------------------ at start

test("an explicit {{memory}} template lists the memories, the project's first, then the pinned bodies; session_start records their paths and hashes", async () => {
  copyFixtures();
  write(join(box.home, "prompts", "SYSTEM.md"), "{{memory}}");
  fake.script({ chunks: ["Hi."] });

  const result = await box.run(RUN, "hello\n", env);

  expect(result.code).toBe(0);
  const system = systemOf(fake.requests[0]!);
  expect(system).toContain(
    [
      "Earlier sessions: memory_search finds memories; memory_get reads one by ID.",
      MARKS_NOTE,
      `- fake-provider-is-the-only-seam-1d2e3f [project] The fake provider is the only seam for provider tests${marked("project", "fake-provider-is-the-only-seam-1d2e3f")}`,
      `- frozen-lockfile-in-a-fresh-worktree-4a5b6c [mistake] Run bun install --frozen-lockfile in a fresh worktree before testing${marked("project", "frozen-lockfile-in-a-fresh-worktree-4a5b6c")}`,
      `- quartermaster-is-a-bun-coding-agent-c1c2c3 [project] Quartermaster is a Bun and TypeScript coding agent${marked("project", "quartermaster-is-a-bun-coding-agent-c1c2c3")}`,
      `- session-records-are-jsonl-7d8e9f [reference] Session records are JSONL files under the sessions folder${marked("project", "session-records-are-jsonl-7d8e9f")}`,
      `- answers-in-british-english-b2e4f6 [user] Answers in British English${marked("user", "answers-in-british-english-b2e4f6")}`,
      `- prefers-bun-for-scripts-and-tests-3f1a2b [user] Prefers Bun over Node for scripts and tests${marked("user", "prefers-bun-for-scripts-and-tests-3f1a2b")}`,
      `- windows-paths-in-shell-commands-7c9d01 [feedback] Write Windows paths with forward slashes in shell commands${marked("user", "windows-paths-in-shell-commands-7c9d01")}`,
      "",
      "Pinned memories:",
      "",
      "quartermaster-is-a-bun-coding-agent-c1c2c3:",
      "The CLI is qm; qm serve backs the desktop app.",
      "",
      "answers-in-british-english-b2e4f6:",
      "Use British spelling: colour, organise, behaviour.",
    ].join("\n"),
  );
  // The system prompt ends with it.
  expect(system.endsWith("Use British spelling: colour, organise, behaviour.")).toBe(true);
  // Superseded, expired and unreadable memories are left out; the unreadable one is warned about.
  for (const id of ["uses-npm-for-installs-0a0b0c", "release-freeze-until-january-e5e6e7", "opinion-with-a-bad-type-999999"]) expect(system).not.toContain(id);
  expect(result.stderr).toContain(`qm: warning: the memory file ${join(userDir(), "opinion-with-a-bad-type-999999.md")} has a "type" that is not one of`);

  const events = records()[0]!;
  expect(start(events).systemPrompt).toBe(system);
  expect(start(events).memory).toEqual({
    index: [
      ref("project", "fake-provider-is-the-only-seam-1d2e3f"),
      ref("project", "frozen-lockfile-in-a-fresh-worktree-4a5b6c"),
      ref("project", "quartermaster-is-a-bun-coding-agent-c1c2c3"),
      ref("project", "session-records-are-jsonl-7d8e9f"),
      ref("user", "answers-in-british-english-b2e4f6"),
      ref("user", "prefers-bun-for-scripts-and-tests-3f1a2b"),
      ref("user", "windows-paths-in-shell-commands-7c9d01"),
    ],
    pinned: [ref("project", "quartermaster-is-a-bun-coding-agent-c1c2c3"), ref("user", "answers-in-british-english-b2e4f6")],
  });
  // The memory tools are core: sent after the built-ins, never asked about.
  expect(fake.requests[0]!.json.tools.map((t: any) => t.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "memory_search", "memory_get", "tasks", "web_search", "delegate"]);
  expectRecordPassesBothChecks(events);
});

test("with no memories the system prompt has no memory part, and no note is recalled", async () => {
  fake.script({ chunks: ["Hi."] });

  await box.run(RUN, "run the tests with bun\n", env);

  const system = systemOf(fake.requests[0]!);
  expect(system).not.toContain("Memories (");
  // Nor the memory tools, or the line on them (ADR-0016): there is nothing for them to find.
  expect(system).not.toContain("memory_search");
  expect(fake.requests[0]!.json.tools.map((t: any) => t.name)).not.toContain("memory_search");
  const events = records()[0]!;
  expect(start(events).memory).toEqual({ index: [], pinned: [] });
  expect(recallNotes(events)).toEqual([]);
});

// ------------------------------------------------------------ recall

test("a developer message gets one recall note before it: the best unseen matches above the threshold, best first", async () => {
  copyFixtures();
  fake.script({ chunks: ["One."], usage: { input: 3000, output: 5, cacheRead: 600 } }, { chunks: ["Two."] }, { chunks: ["Three."] });

  await box.run(RUN, "the fake provider in tests\nhow do I run the tests with bun\nthe fake provider in tests, once more\n", env);

  const events = records()[0]!;
  const users = userMessages(events);
  // First message: only the fake-provider memory scores above the threshold; two weaker matches are left out.
  expect(users[0].by).toBe("memory");
  expect(textOf(users[0].message.content)).toBe(
    [
      "Memories that may bear on the next message (read one whole with memory_get):",
      `- fake-provider-is-the-only-seam-1d2e3f: The fake provider is the only seam for provider tests${marked("project", "fake-provider-is-the-only-seam-1d2e3f", "score 6.81; ")}`,
    ].join("\n"),
  );
  expect(users[0].memories).toEqual([ref("project", "fake-provider-is-the-only-seam-1d2e3f")]);
  expect(textOf(users[1].message.content)).toBe("the fake provider in tests");
  expect(users[1].by).toBeUndefined();

  // Second message: the two that now score above it, best first; the fake-provider memory is seen, and the
  // pinned Quartermaster memory (below the threshold anyway) is never recalled.
  expect(users[2].by).toBe("memory");
  expect(textOf(users[2].message.content)).toBe(
    [
      "Memories that may bear on the next message (read one whole with memory_get):",
      `- frozen-lockfile-in-a-fresh-worktree-4a5b6c: Run bun install --frozen-lockfile in a fresh worktree before testing${marked("project", "frozen-lockfile-in-a-fresh-worktree-4a5b6c", "score 2.28; ")}`,
      `- prefers-bun-for-scripts-and-tests-3f1a2b: Prefers Bun over Node for scripts and tests${marked("user", "prefers-bun-for-scripts-and-tests-3f1a2b", "score 2.26; ")}`,
    ].join("\n"),
  );
  expect(users[2].memories).toEqual([ref("project", "frozen-lockfile-in-a-fresh-worktree-4a5b6c"), ref("user", "prefers-bun-for-scripts-and-tests-3f1a2b")]);
  expect(textOf(users[3].message.content)).toBe("how do I run the tests with bun");

  // Third message: everything it matches has been seen, so no note.
  expect(users.slice(4).map((u) => textOf(u.message.content))).toEqual(["the fake provider in tests, once more"]);

  // The note goes to the model as its own message, before the developer's.
  const second = fake.requests[1]!.json.messages;
  expect(second.slice(-2).map((m: any) => [m.role, textOf(m.content)])).toEqual([
    ["user", textOf(users[2].message.content)],
    ["user", "how do I run the tests with bun"],
  ]);
  expectRecordPassesBothChecks(events);

  const inspected = inspectRequest(events, 1);
  const rebuilt = rebuildRequest(events, 1);
  if (!inspected?.verified || !rebuilt.ok) throw new Error("captured request did not verify");
  expect(rebuilt.bytes).toEqual(fake.requests[0]!.bytes);
  expect(inspected.hash).toBe(sha256(fake.requests[0]!.bytes));
  const sections = inspected.parts.flatMap(part => part.breakdown ?? []);
  expect(sections.find(section => section.category === "startup_memory")?.text).toContain("Pinned memories:");
  expect(sections.find(section => section.category === "recalled_memory")?.text).toBe(textOf(users[0].message.content));
  for (const part of inspected.parts.filter(part => part.breakdown)) {
    expect(part.breakdown!.reduce((sum, section) => sum + section.estimatedTokens, 0)).toBe(part.estimatedTokens);
    expect(part.breakdown!.reduce((sum, section) => sum + section.cachedTokens, 0)).toBe(part.cachedTokens);
  }
  const turn = contextReport(events).turns[0];
  if (!turn || turn.request === null) throw new Error("request must appear in the context report");
  for (const category of ["persona", "startup_memory", "recalled_memory"] as const) expect(turn.categories[category]).toBeGreaterThan(0);
  expect(Object.values(turn.categories).reduce((sum, count) => sum + count, 0)).toBe(turn.total);

  // Same verified wire but no trustworthy alignment: do not infer recall from its text.
  const changed = events.map(e => e.seq === users[0].seq ? { ...e, message: { role: "user", content: "Not the sent note" } } : e);
  const unaligned = inspectRequest(changed, 1);
  if (!unaligned?.verified) throw new Error("changing message evidence must not affect wire verification");
  expect(unaligned.cache).toEqual(inspected.cache);
  expect(unaligned.parts.flatMap(p => p.breakdown ?? []).some(s => s.category === "recalled_memory")).toBe(false);
});

test("a custom system without {{memory}} records no startup pins, recalls the unsent pin, then remembers that recall on continuation", async () => {
  copyFixtures();
  const template = "Custom system. Literal: {{persona}}";
  write(join(box.home, "prompts", "SYSTEM.md"), template);
  write(join(box.home, "prompts", "PERSONA.md"), "Unexpected persona.");
  const message = "fix the colour of the button\n";
  const pinned = ref("user", "answers-in-british-english-b2e4f6");
  fake.script({ chunks: ["Done."] }, { chunks: ["Still done."] });

  const result = await box.run(RUN, message, env);
  expect(result.code, result.stderr).toBe(0);
  const events = records()[0]!;
  const beginning = start(events);
  expect(beginning.memory).toEqual({ index: [], pinned: [] });
  expect(beginning.prompts["PERSONA.md"]).toBeUndefined();
  expect(systemOf(fake.requests[0]!)).toBe(template);
  expect(recallNotes(events).map(note => note.memories)).toEqual([[pinned]]);
  expect(textOf(fake.requests[0]!.json.messages[0].content)).toContain(pinned.id);

  // The continued request keeps the original system and the original recall
  // note in history, but does not add a second one for the same memory.
  write(join(box.home, "prompts", "SYSTEM.md"), "{{memory}}");
  expect((await box.run(["run", "--continue", beginning.sessionId], message, env)).code).toBe(0);
  const resumed = records()[0]!;
  expect(systemOf(fake.requests[1]!)).toBe(template);
  expect(recallNotes(resumed)).toEqual(recallNotes(events));
  expectRecordPassesBothChecks(resumed);
});

test("a pinned memory is seen from the start and never recalled", async () => {
  copyFixtures();
  // The message matches the pinned British English memory well above the threshold (memory-index.test.ts searches it).
  const index = new MemoryIndex(box.home);
  index.refresh(box.work);
  expect(index.search("fix the colour of the button", { cwd: box.work })[0]).toMatchObject({ id: "answers-in-british-english-b2e4f6", relevance: expect.any(Number) });
  expect(index.search("fix the colour of the button", { cwd: box.work })[0]!.relevance).toBeGreaterThan(RECALL_THRESHOLD);
  index.close();
  fake.script({ chunks: ["Done."] });

  await box.run(RUN, "fix the colour of the button\n", env);

  expect(recallNotes(records()[0]!)).toEqual([]);
});

test("memory.recallCount caps a note, and memory.recall false turns recall off", async () => {
  copyFixtures();
  write(join(box.home, "config.json"), JSON.stringify({ memory: { recallCount: 1 } }));
  fake.script({ chunks: ["One."] });
  await box.run(RUN, "how do I run the tests with bun\n", env);
  expect(recallNotes(records()[0]!).map((note) => note.memories.map((m: any) => m.id))).toEqual([["frozen-lockfile-in-a-fresh-worktree-4a5b6c"]]);

  write(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ memory: { recall: false } }));
  fake.script({ chunks: ["Two."] });
  await box.run(RUN, "how do I run the tests with bun\n", env);
  const second = records()[1]!;
  expect(recallNotes(second)).toEqual([]);
  const first = start(records()[0]!);
  expect(first.memory.index.map((ref: { id: string }) => ref.id)).toEqual([
    "quartermaster-is-a-bun-coding-agent-c1c2c3", "answers-in-british-english-b2e4f6",
  ]);
  expect(first.systemPrompt).toContain("Use British spelling");
  expect(first.systemPrompt).not.toContain("frozen-lockfile-in-a-fresh-worktree");
  expect(start(second).settings.memory).toEqual({ recall: false, recallCount: 1, integrity: false });
  // The index and the tools stay.
  expect(start(second).memory.index).toHaveLength(7);
});

// ------------------------------------------------------------ the tools

test("memory_search returns compact matches and memory_get a memory whole, which then counts as seen", async () => {
  copyFixtures();
  fake.script(
    { chunks: [], toolUse: { id: "toolu_s", name: "memory_search", input: { query: "shell paths on windows" } } },
    { chunks: [], toolUse: { id: "toolu_g", name: "memory_get", input: { id: "windows-paths-in-shell-commands-7c9d01" } } },
    { chunks: [], toolUse: { id: "toolu_old", name: "memory_get", input: { id: "uses-npm-for-installs-0a0b0c" } } },
    { chunks: ["Noted."] },
    { chunks: ["Done."] },
  );

  await box.run(RUN, "remember anything?\nquote windows shell paths\n", env);

  const events = records()[0]!;
  const results = events.filter((e) => e.type === "tool_result").map((e: any) => [e.message.toolName, e.message.isError, textOf(e.message.content)]);
  expect(results).toEqual([
    ["memory_search", false, `- windows-paths-in-shell-commands-7c9d01 [feedback] Write Windows paths with forward slashes in shell commands${marked("user", "windows-paths-in-shell-commands-7c9d01", "score 8.68; ")}`],
    [
      "memory_get",
      false,
      [
        "id: windows-paths-in-shell-commands-7c9d01",
        "type: feedback",
        "whose: the user's",
        "description: Write Windows paths with forward slashes in shell commands",
        `Check before relying on this memory${marked("user", "windows-paths-in-shell-commands-7c9d01")}.`,
        "tags: windows, shell, paths",
        "",
        "Backslashes get eaten by Git Bash. Forward slashes work in PowerShell and Git Bash alike.",
      ].join("\n"),
    ],
    ["memory_get", true, "The memory uses-npm-for-installs-0a0b0c was superseded by prefers-bun-for-scripts-and-tests-3f1a2b; read that one instead."],
  ]);
  // Never asked about.
  const decisions = events.filter((e) => e.type === "permission").map((e: any) => [e.name, e.by]);
  expect(decisions).toEqual([
    ["memory_search", "read_only"],
    ["memory_get", "read_only"],
    ["memory_get", "read_only"],
  ]);
  // The memory it read is seen: the next message, which matches it best, recalls nothing.
  expect(recallNotes(events)).toEqual([]);
  expectRecordPassesBothChecks(events);
});

test("a Handoff is found by memory_search with kind handoff, and never recalled", async () => {
  fake.script({ chunks: ["Found the widget in gizmo.ts."] }, { chunks: ["Goal: rename the zanzibar widget.\nNext steps: finish the zanzibar rename."] });
  await box.run(RUN, "find the zanzibar widget\n/handoff\nq\n", env);
  const first = records()[0]!;
  const sessionId = start(first).sessionId;
  expect(first.some((e) => e.type === "handoff")).toBe(true);

  fake.script(
    { chunks: [], toolUse: { id: "toolu_h", name: "memory_search", input: { query: "zanzibar widget", kind: "handoff" } } },
    { chunks: [], toolUse: { id: "toolu_m", name: "memory_search", input: { query: "zanzibar widget" } } },
    { chunks: [], toolUse: { id: "toolu_g", name: "memory_get", input: { id: `handoff-${sessionId}` } } },
    { chunks: ["Done."] },
  );
  await box.run(RUN, "carry on with the zanzibar widget\n", env);

  const second = records()[1]!;
  expect(recallNotes(second)).toEqual([]);
  const results = second.filter((e) => e.type === "tool_result").map((e: any) => textOf(e.message.content));
  expect(results[0]).toMatch(new RegExp(`^- handoff-${sessionId} Handoff of session ${sessionId} \\(\\d{4}-\\d{2}-\\d{2}\\): Goal: rename the zanzibar widget\\. \\(score \\d+\\.\\d\\d\\)$`));
  expect(results[1]).toBe('No memories match "zanzibar widget".');
  expect(results[2]).toContain("kind: handoff\n");
  expect(results[2]).toContain("Next steps: finish the zanzibar rename.");
  expectRecordPassesBothChecks(second);
});

// ------------------------------------------------------------ the index

test("an edited memory file is picked up by the next session, and qm memory reindex rebuilds the index from the files", async () => {
  copyFixtures();
  write(join(box.home, "prompts", "SYSTEM.md"), "{{memory}}");
  fake.script({ chunks: ["One."] });
  await box.run(RUN, "hello\n", env);

  const file = join(userDir(), "prefers-bun-for-scripts-and-tests-3f1a2b.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("Prefers Bun over Node", "Prefers Deno over Node"));
  fake.script({ chunks: ["Two."] });
  await box.run(RUN, "hello\n", env);
  expect(systemOf(fake.requests[1]!)).toContain("- prefers-bun-for-scripts-and-tests-3f1a2b [user] Prefers Deno over Node for scripts and tests");
  expect(start(records()[1]!).memory.index).toContainEqual(ref("user", "prefers-bun-for-scripts-and-tests-3f1a2b"));

  // A damaged index is thrown away and built again from the files.
  writeFileSync(join(box.home, "index.db"), "not a database");
  const result = await box.run(["memory", "reindex"], "", env);
  expect(result.stderr).toContain("opinion-with-a-bad-type-999999.md");
  expect(result.code).toBe(0);
  expect(result.stdout).toContain(`Memory index rebuilt: 7 memories and 0 Handoffs for ${box.work}.`);
});

test("a project cannot turn off Memory Integrity to inject unreviewed pins or recalls", async () => {
  copyFixtures();
  write(join(box.home, "config.json"), JSON.stringify({ memory: { integrity: true } }));
  write(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ memory: { integrity: false } }));
  fake.script({ chunks: ["OK."] });
  expect((await box.run(RUN, "how do I run the tests with bun\n", env)).code).toBe(0);
  const events = records()[0]!;
  expect(start(events).settings.memory.integrity).toBe(true);
  expect(systemOf(fake.requests[0]!)).not.toContain("British spelling");
  expect(start(events).memory).toEqual({ index: [], pinned: [] });
  expect(recallNotes(events)).toHaveLength(0);
  expectRecordPassesBothChecks(events);
});
