import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import { FileOutputStore, INDEX_FILE, sha256Of } from "../src/context/output-store.ts";
import type { SessionEvent } from "../src/record.ts";
import { MAX_MATCHES, resultSearchTool } from "../src/tools/result-search.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox } from "./harness.ts";

/**
 * Milestone 7B, ticket 04: the Output Store's SQLite index, and `result_search`,
 * which searches one of the session's own stored outputs by regex or line range.
 * Off unless `tools.result_search` is on.
 */

let scratch: string;
const stores: FileOutputStore[] = [];
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "qm-result-search-"));
});
afterEach(() => {
  // Closed first: Windows will not remove an open index.
  for (const store of stores.splice(0)) store.close();
  rmSync(scratch, { recursive: true, force: true });
});

function storeIn(name: string, options?: { events?: () => readonly SessionEvent[] }) {
  const store = new FileOutputStore(join(scratch, `${name}.outputs`), options);
  stores.push(store);
  return store;
}

const LONG = Array.from({ length: 300 }, (_, i) => (i % 2 === 0 ? `line ${i + 1} ok` : `line ${i + 1} error: failed`)).join("\n") + "\n";

async function search(store: FileOutputStore, args: { sha256: string; pattern?: string; lines?: string }, cap = 30_000) {
  const tool = resultSearchTool({ cwd: scratch, outputCap: cap }, () => store);
  const result = await tool.execute("call", args, undefined);
  return (result.content[0] as { text: string }).text;
}

async function refusal(store: FileOutputStore, args: { sha256: string; pattern?: string; lines?: string }): Promise<string> {
  try {
    await search(store, args);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected a refusal");
}

test("found by its full hash, a prefix of 8 or more, or the path it was stored at, upper case and slashes as given", async () => {
  const store = storeIn("s");
  const stored = store.put(LONG, { toolCallId: "toolu_1", toolName: "shell" });
  for (const ref of [stored.sha256, stored.sha256.slice(0, 8), stored.sha256.slice(0, 20).toUpperCase(), stored.path, stored.path.replaceAll("\\", "/"), `${stored.sha256}.txt`]) {
    expect(await search(store, { sha256: ref, lines: "2" })).toBe("2\tline 2 error: failed\n[lines 2-2 of 300]");
  }
});

test("neither pattern nor lines: what the output is, and its first lines", async () => {
  const store = storeIn("s");
  const stored = store.put(LONG, { toolCallId: "toolu_1", toolName: "shell" });
  const text = await search(store, { sha256: stored.sha256 });
  expect(text.split("\n")[0]).toBe(`Stored output ${stored.sha256.slice(0, 12)} of shell: ${LONG.length} characters, 300 lines.`);
  expect(text).toContain("1\tline 1 ok\n2\tline 2 error: failed\n");
  expect(text.endsWith("10\tline 10 error: failed\n[lines 1-10 of 300: give pattern or lines for more]")).toBe(true);
});

test("a pattern: the matching lines, numbered, at most MAX_MATCHES, and a count of the rest", async () => {
  const store = storeIn("s");
  const stored = store.put(LONG, { toolCallId: "toolu_1", toolName: "shell" });
  const text = await search(store, { sha256: stored.sha256, pattern: "error" });
  const lines = text.split("\n");
  expect(lines.length).toBe(MAX_MATCHES + 1);
  expect(lines[0]).toBe("2\tline 2 error: failed");
  expect(lines[MAX_MATCHES - 1]).toBe(`${2 * MAX_MATCHES}\tline ${2 * MAX_MATCHES} error: failed`);
  expect(lines.at(-1)).toBe(`[150 matching lines of 300; ${150 - MAX_MATCHES} more not shown: narrow the pattern or give lines]`);

  // Within a range, and none at all.
  expect(await search(store, { sha256: stored.sha256, pattern: "line 1\\d\\d error", lines: "120-125" })).toBe(
    "120\tline 120 error: failed\n122\tline 122 error: failed\n124\tline 124 error: failed\n[3 matching lines in lines 120-125 of 300]",
  );
  expect(await search(store, { sha256: stored.sha256, pattern: "nothing like this" })).toBe(`No line of stored output ${stored.sha256.slice(0, 12)} matches "nothing like this". It has 300 lines.`);
});

test("a line range: those lines numbered; past the end, the rest; under the cap, where it stopped", async () => {
  const store = storeIn("s");
  const stored = store.put(LONG, { toolCallId: "toolu_1", toolName: "read" });
  expect(await search(store, { sha256: stored.sha256, lines: "120-122" })).toBe("120\tline 120 error: failed\n121\tline 121 ok\n122\tline 122 error: failed\n[lines 120-122 of 300]");
  expect(await search(store, { sha256: stored.sha256, lines: "299-" })).toBe("299\tline 299 ok\n300\tline 300 error: failed\n[lines 299-300 of 300]");
  expect(await search(store, { sha256: stored.sha256, lines: "400-410" })).toBe(`[no lines: stored output ${stored.sha256.slice(0, 12)} has 300]`);
  // A small cap: the output stays within it and says what to ask for next.
  const capped = await search(store, { sha256: stored.sha256, lines: "1-300" }, 400);
  expect(capped.length).toBeLessThanOrEqual(400);
  expect(capped).toMatch(/\[lines 1-\d+ of 300: the cap stopped here, ask for "\d+-300"\]$/);
});

test("refused, saying what to do: an unknown hash, a short one, an ambiguous prefix, a bad regex, a bad range", async () => {
  const store = storeIn("s");
  const stored = store.put(LONG, { toolCallId: "toolu_1", toolName: "shell" });
  expect(await refusal(store, { sha256: "0".repeat(64) })).toStartWith(`No stored output ${"0".repeat(64)} in this session. Give the sha256 or the path`);
  expect(await refusal(store, { sha256: "abc" })).toBe("abc is too short to name a stored output: give its full sha256, at least 8 characters of it, or its path.");
  expect(await refusal(store, { sha256: stored.sha256, pattern: "(unclosed" })).toStartWith('Invalid pattern "(unclosed": ');
  expect(await refusal(store, { sha256: stored.sha256, pattern: "(unclosed" })).toEndWith('Give a JavaScript regular expression, such as "error|failed".');
  expect(await refusal(store, { sha256: stored.sha256, lines: "ten" })).toStartWith('Invalid lines "ten": give a range such as "120-180"');

  // Two outputs whose hashes share a prefix cannot both be stored on purpose; two files named so stand in for them.
  const a = "abcdef01" + "0".repeat(56);
  const b = "abcdef01" + "1".repeat(56);
  writeFileSync(store.pathOf(a), "a");
  writeFileSync(store.pathOf(b), "b");
  expect(await refusal(store, { sha256: "abcdef01" })).toBe("abcdef01 fits 2 stored outputs (abcdef010000, abcdef011111): give more of the sha256.");
});

test("scoped to the session's own outputs: a path elsewhere is refused, another session's hash is not found", async () => {
  const mine = storeIn("mine");
  const theirs = storeIn("theirs");
  const stored = theirs.put("their secret output", { toolCallId: "toolu_9", toolName: "read" });
  mine.put(LONG, { toolCallId: "toolu_1", toolName: "shell" });
  const notMine = /is not one of this session's stored outputs: give the sha256 or the path/;
  expect(await refusal(mine, { sha256: stored.path })).toMatch(notMine);
  expect(await refusal(mine, { sha256: join(mine.dir, "..", "theirs.outputs", `${stored.sha256}.txt`) })).toMatch(notMine);
  expect(await refusal(mine, { sha256: join(scratch, "elsewhere.txt") })).toMatch(notMine);
  expect(await refusal(mine, { sha256: join(mine.dir, INDEX_FILE) })).toMatch(notMine);
  expect(await refusal(mine, { sha256: stored.sha256 })).toStartWith(`No stored output ${stored.sha256} in this session.`);
  expect(await refusal(mine, { sha256: stored.sha256.slice(0, 10) })).toStartWith("No stored output");
});

test("a result_search result, stored in its turn, can itself be searched", async () => {
  const store = storeIn("s");
  const first = store.put(LONG, { toolCallId: "toolu_1", toolName: "shell" });
  const found = await search(store, { sha256: first.sha256, pattern: "line 1\\d error" });
  const again = store.put(found, { toolCallId: "toolu_2", toolName: "result_search" });
  expect(await search(store, { sha256: again.sha256 })).toStartWith(`Stored output ${again.sha256.slice(0, 12)} of result_search: ${found.length} characters, 6 lines.\n1\t10\tline 10 error: failed`);
  expect(await search(store, { sha256: again.sha256, pattern: "18" })).toBe("5\t18\tline 18 error: failed\n[1 matching line of 6]");
});

// ------------------------------------------------------------------ the index

function rows(dir: string) {
  const db = new Database(join(dir, INDEX_FILE), { readonly: true });
  try {
    return db.query("SELECT tool_call_id, tool_name, sha256, chars, lines, version FROM results ORDER BY id").all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

test("each stored result is a row: its call, its tool, its hash, characters and lines; text put without a call is not indexed", () => {
  const store = storeIn("s");
  const one = store.put(LONG, { toolCallId: "toolu_1", toolName: "shell" });
  store.put(LONG, { toolCallId: "toolu_2", toolName: "read" });
  store.put("no call");
  store.close();
  expect(rows(store.dir)).toEqual([
    { tool_call_id: "toolu_1", tool_name: "shell", sha256: one.sha256, chars: LONG.length, lines: 300, version: pkg.version },
    { tool_call_id: "toolu_2", tool_name: "read", sha256: one.sha256, chars: LONG.length, lines: 300, version: pkg.version },
  ]);
  // A replay's store, given no calls, leaves no index behind.
  const replayed = storeIn("replayed");
  replayed.put("x");
  expect(existsSync(join(replayed.dir, INDEX_FILE))).toBe(false);
});

/** A record as the runner writes it: a tool_result whose details.shown names the stored output. */
const recordOf = (sha256: string): SessionEvent[] => [
  { seq: 0, time: "2026-12-01T00:00:00.000Z", type: "session_start" },
  { seq: 1, time: "2026-12-01T00:00:01.000Z", type: "tool_result", message: { role: "toolResult", toolCallId: "toolu_1", toolName: "shell", details: { shown: { sha256 } } } },
];

test("a deleted index is rebuilt from the record and the folder", async () => {
  const first = storeIn("s");
  const stored = first.put(LONG, { toolCallId: "toolu_1", toolName: "shell" });
  writeFileSync(first.pathOf(sha256Of("left by a lost record line")), "left by a lost record line");
  first.close();
  rmSync(join(first.dir, INDEX_FILE));

  const store = storeIn("s", { events: () => recordOf(stored.sha256) });
  expect(await search(store, { sha256: stored.sha256 })).toStartWith(`Stored output ${stored.sha256.slice(0, 12)} of shell: `);
  store.close();
  expect(rows(store.dir)).toEqual([
    { tool_call_id: "toolu_1", tool_name: "shell", sha256: stored.sha256, chars: LONG.length, lines: 300, version: null },
    { tool_call_id: null, tool_name: null, sha256: sha256Of("left by a lost record line"), chars: 26, lines: 1, version: null },
  ]);
});

test("a damaged index does not stop the store or the tool: it is rebuilt, and without one the files serve", async () => {
  const dir = join(scratch, "s.outputs");
  const seed = storeIn("s");
  const stored = seed.put(LONG);
  writeFileSync(join(dir, INDEX_FILE), "this is not a database, it is a damaged file ".repeat(100));

  const store = storeIn("s", { events: () => recordOf(stored.sha256) });
  expect(await search(store, { sha256: stored.sha256.slice(0, 8), lines: "1" })).toBe("1\tline 1 ok\n[lines 1-1 of 300]");
  store.put("after", { toolCallId: "toolu_2", toolName: "read" });
  store.close();
  expect(rows(dir).map((row) => row.tool_call_id)).toEqual(["toolu_1", "toolu_2"]);

  // An index that cannot be opened at all (a folder in its place): the files alone serve, and put still stores.
  rmSync(join(dir, INDEX_FILE));
  const blocked = storeIn("s");
  const folderInTheWay = join(dir, INDEX_FILE);
  mkdirSync(join(folderInTheWay, "x"), { recursive: true });
  const later = blocked.put("later", { toolCallId: "toolu_3", toolName: "read" });
  expect(blocked.get(later.sha256)).toBe("later");
  expect(await search(blocked, { sha256: stored.sha256 })).toStartWith(`Stored output ${stored.sha256.slice(0, 12)}: `);
});

// ------------------------------------------------------------- real sessions

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--tool-output-cap", "600"];

/** The text of each tool result the model was sent in a request. */
function toolResults(request: { json: any }): string[] {
  const found: string[] = [];
  for (const message of request.json.messages) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === "tool_result") found.push(typeof block.content === "string" ? block.content : block.content.map((c: any) => c.text ?? "").join(""));
    }
  }
  return found;
}

test("a real session with tools.result_search on: a shortened read is searched by its hash, unasked; it is kept when continued, and deleted with the session", async () => {
  const fake = startFakeProvider();
  const box = sandbox();
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  try {
    await box.run(["login", "anthropic"], KEY + "\n");
    writeFileSync(join(box.home, "config.json"), JSON.stringify({ tools: { result_search: true } }));
    writeFileSync(join(box.work, "big.txt"), LONG);
    const sha256 = sha256Of(LONG);
    fake.script(
      { chunks: [], toolUse: { name: "read", input: { path: "big.txt" } } },
      { chunks: [], toolUse: { name: "result_search", input: { sha256: sha256.slice(0, 12), pattern: "line 15\\d error" } } },
      { chunks: ["Found them."] },
    );
    const result = await box.run(RUN, "find the errors near line 150\n", env);
    expect(result.code).toBe(0);

    const events = box.records()[0]! as any[];
    const start = events.find((event) => event.type === "session_start");
    const names = start.tools.map((tool: any) => tool.name);
    expect(names).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "result_search", "tasks", "web_search", "delegate"]);
    expect(fake.requests[0]!.json.tools.map((tool: any) => tool.name)).toEqual(names);
    const definition = start.tools.find((tool: any) => tool.name === "result_search");
    expect(definition.description).toStartWith("Search or read part of a tool output that was shortened or not resent");
    // What it costs every request it is sent in: 515 characters when written.
    expect(JSON.stringify(definition).length).toBeLessThanOrEqual(520);

    // The read was shortened, and its notice says where the whole is; the search found the lines in it.
    const results = events.filter((event) => event.type === "tool_result").map((event) => event.message);
    expect(results[0].details.shown.rule).not.toBe("whole");
    expect(results[0].details.shown.sha256).toBe(sha256);
    const [, searched] = toolResults(fake.requests[2]!);
    expect(searched).toBe("150\tline 150 error: failed\n152\tline 152 error: failed\n154\tline 154 error: failed\n156\tline 156 error: failed\n158\tline 158 error: failed\n[5 matching lines of 300]");
    const decisions = events.filter((event) => event.type === "permission").map((event) => [event.name, event.decision, event.how]);
    expect(decisions).toEqual([
      ["read", "allowed", "read_only"],
      ["result_search", "allowed", "read_only"],
    ]);

    // The index has a row for each result, and was closed with the session.
    const outputs = join(box.home, "sessions", `${start.sessionId}.outputs`);
    expect(rows(outputs).map((row) => [row.tool_call_id, row.tool_name])).toEqual(results.map((message: any) => [message.toolCallId, message.toolName]));

    // Continued with the setting now off, the session keeps the tool its record has, and searches by path.
    writeFileSync(join(box.home, "config.json"), JSON.stringify({ tools: { result_search: false } }));
    fake.script({ chunks: [], toolUse: { name: "result_search", input: { sha256: results[0].details.shown.path, lines: "7-8" } } }, { chunks: ["Read them."] });
    const continued = await box.run(["run", "--continue", start.sessionId], "lines 7 and 8\n", env);
    expect(continued.code).toBe(0);
    expect(fake.requests[3]!.json.tools.map((tool: any) => tool.name)).toEqual(names);
    expect(toolResults(fake.requests[4]!).at(-1)).toBe("7\tline 7 ok\n8\tline 8 error: failed\n[lines 7-8 of 300]");

    // Deleted, its outputs folder goes to the trash, index and all.
    const deleted = await box.run(["sessions", "delete", start.sessionId]);
    expect(deleted.code).toBe(0);
    expect(existsSync(outputs)).toBe(false);
    const trashed = join(box.home, "trash", "sessions", `${start.sessionId}.outputs`);
    expect(existsSync(join(trashed, `${sha256}.txt`))).toBe(true);
    expect(rows(trashed).length).toBe(results.length + 1);
  } finally {
    await fake.stop();
    box.cleanup();
  }
}, 60_000);

test("a session started with result_search off does not get it when continued with it on", async () => {
  const fake = startFakeProvider();
  const box = sandbox();
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  try {
    await box.run(["login", "anthropic"], KEY + "\n");
    fake.script({ chunks: ["Hello."] });
    expect((await box.run(RUN, "hi\n", env)).code).toBe(0);
    const id = String(box.records()[0]!.find((event) => event.type === "session_start")!.sessionId);
    const before = fake.requests[0]!.json.tools.map((tool: any) => tool.name);
    expect(before).not.toContain("result_search");

    writeFileSync(join(box.home, "config.json"), JSON.stringify({ tools: { result_search: true } }));
    fake.script({ chunks: ["Again."] });
    expect((await box.run(["run", "--continue", id], "again\n", env)).code).toBe(0);
    expect(fake.requests[1]!.json.tools.map((tool: any) => tool.name)).toEqual(before);
  } finally {
    await fake.stop();
    box.cleanup();
  }
}, 60_000);

test("a store that is never closed leaves its folder free to remove: the index is open only while it is used", async () => {
  // A session that ends without closing its store (a crash, a test that never ends it) must not keep the
  // folder locked: on Windows an open file cannot be removed, and the trash moves the whole folder.
  const store = new FileOutputStore(join(mkdtempSync(join(tmpdir(), "qm-index-")), "s.outputs"));
  const stored = store.put(LONG, { toolCallId: "toolu_1", toolName: "shell" });
  expect(store.find(stored.sha256.slice(0, 12))?.from).toEqual([expect.objectContaining({ toolCallId: "toolu_1", toolName: "shell" })]);
  expect(existsSync(join(store.dir, INDEX_FILE))).toBe(true);
  rmSync(store.dir, { recursive: true });
  expect(existsSync(store.dir)).toBe(false);
});
