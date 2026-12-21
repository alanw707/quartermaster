import { sha256 } from "../src/checkpoints/store.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { maskText } from "../src/context/masking.ts";
import { FileOutputStore } from "../src/context/output-store.ts";
import { choose, DEFAULT_PREVIEW_RULES } from "../src/context/preview.ts";
import { replay } from "../src/context/replay.ts";
import { toolResultCosts } from "../src/inspect.ts";
import { decideWithoutAsking, describeCall } from "../src/permissions.ts";
import { BUILTIN_PROMPTS } from "../src/prompts.ts";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * The tool-interface comparison's three arms (milestone 7B, ticket 05), `tools.interface`: `default`, today's tools;
 * `short`, the same tools with shortened descriptions; `file`, one `file` tool in place of read, write and edit,
 * dispatched to the same handlers and decided by the same permission checks. Real `qm` over the fake provider.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"];
const DEFAULT_NAMES = ["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"];
const STALE = (path: string) => `${path} changed since you last read it. Read it again before changing it.`;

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
  await fake.stop();
  box.cleanup();
});

const useInterface = (name: string) => writeFileSync(join(box.home, "config.json"), JSON.stringify({ tools: { interface: name } }));
const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const startOf = (events: SessionEvent[]) => events.find((e) => e.type === "session_start") as any;
const byName = (tools: any[]) => Object.fromEntries(tools.map((tool) => [tool.name, tool]));
const resultOf = (events: SessionEvent[], id: string) => (events.find((e) => e.type === "tool_result" && (e.message as any).toolCallId === id)!.message as any);

async function startWith(name: string): Promise<SessionEvent[]> {
  useInterface(name);
  fake.script({ chunks: ["Hello."] });
  const before = new Set(box.recordFiles());
  const result = await box.run(RUN, "hi\n", env);
  expect(result.code).toBe(0);
  const records = box.records();
  return records[box.recordFiles().findIndex((file) => !before.has(file))]!;
}

test("each arm's session_start.tools: default unchanged, short the same tools described shorter, file in place of read, write and edit", async () => {
  const plain = startOf(await startWith("default"));
  const short = startOf(await startWith("short"));
  const file = startOf(await startWith("file"));

  expect(plain.settings.tools.interface).toBe("default");
  expect(plain.tools.map((t: any) => t.name)).toEqual(DEFAULT_NAMES);
  expect(plain.prompts["tools/read.md"]).toBe("builtin");
  for (const tool of plain.tools.filter((t: any) => BUILTIN_PROMPTS[`tools/${t.name}.md`])) {
    expect(tool.description).toBe(BUILTIN_PROMPTS[`tools/${tool.name}.md`]!.trim().replace("{{shell}}", "PowerShell"));
  }

  // Short: the same tools in the same order with the same schemas; every built-in description shorter, from tools/short/.
  expect(short.settings.tools.interface).toBe("short");
  expect(short.tools.map((t: any) => t.name)).toEqual(DEFAULT_NAMES);
  const plainTools = byName(plain.tools);
  for (const tool of short.tools) {
    expect(tool.parameters).toEqual(plainTools[tool.name].parameters);
    if (BUILTIN_PROMPTS[`tools/short/${tool.name}.md`]) {
      expect(tool.description.length).toBeLessThan(plainTools[tool.name].description.length);
      expect(short.prompts[`tools/short/${tool.name}.md`]).toBe("builtin");
    } else {
      // `tasks` is the built-in extension's, described by its own file in every arm.
      expect(tool.description).toBe(plainTools[tool.name].description);
    }
  }
  expect(byName(short.tools).write.description).toContain("Read an existing file first");
  expect(byName(short.tools).edit.description).toContain("Read the file first");
  expect(JSON.stringify(short.tools).length).toBeLessThan(JSON.stringify(plain.tools).length);

  // File: `file` where read was, the other tools as they are.
  expect(file.tools.map((t: any) => t.name)).toEqual(["file", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"]);
  const tool = byName(file.tools).file;
  expect(tool.description).toBe(BUILTIN_PROMPTS["tools/file.md"]!.trim());
  expect(file.prompts["tools/file.md"]).toBe("builtin");
  expect(tool.parameters.required).toEqual(["op", "path"]);
  expect(tool.parameters.properties.op.anyOf.map((o: any) => o.const)).toEqual(["read", "write", "edit"]);
  expect(Object.keys(tool.parameters.properties)).toEqual(["op", "path", "offset", "limit", "content", "oldText", "newText"]);
  for (const other of ["shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"]) expect(byName(file.tools)[other]).toEqual(plainTools[other]);
  // What each request carries is what the record says.
  expect(fake.requests.at(-1)!.json.tools.map((t: any) => t.name)).toEqual(file.tools.map((t: any) => t.name));
}, 60_000);

test("tools.interface takes default, short, file or compact, and refuses anything else", async () => {
  useInterface("tiny");
  const result = await box.run(RUN, "hi\n", env);
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain('"tools.interface" that is not a tool interface (default, short, file, compact)');
}, 30_000);

test("file at the ask level: a read is never asked about, a write and an edit are, as write and edit; the stale-file guard and checkpoints as theirs", async () => {
  useInterface("file");
  writeFileSync(join(box.work, "a.txt"), "one\n");
  writeFileSync(join(box.work, "b.txt"), "theirs\n");
  fake.script(
    call("r1", "file", { op: "read", path: "a.txt" }),
    call("e1", "file", { op: "edit", path: "a.txt", oldText: "one", newText: "uno" }),
    call("w1", "file", { op: "write", path: "b.txt", content: "mine\n" }),
    call("w2", "file", { op: "write", path: "c.txt", content: "fresh\n" }),
    call("x1", "file", { op: "read", path: "a.txt", content: "stray" }),
    { chunks: ["Done."] },
  );
  const result = await box.run(RUN, "change them\ny\ny\ny\n", env);
  expect(result.code).toBe(0);

  // Asked three times, each as the op's own tool is asked.
  expect(result.stdout.split("Allow?").length - 1).toBe(3);
  expect(result.stdout).toContain("Permission needed to edit a.txt, replacing:");
  expect(result.stdout).toContain("Permission needed to write b.txt (5 characters):");
  expect(result.stdout).toContain("Permission needed to write c.txt (6 characters):");

  const events = box.records()[0]!;
  const permissions = events.filter((e) => e.type === "permission").map((e: any) => [e.toolCallId, e.name, e.decision, e.how]);
  expect(permissions).toEqual([
    ["r1", "file", "allowed", "read_only"],
    ["e1", "file", "allowed", "asked"],
    ["w1", "file", "allowed", "asked"],
    ["w2", "file", "allowed", "asked"],
    ["x1", "file", "allowed", "read_only"],
  ]);
  // Recorded as the model called it.
  expect(events.filter((e) => e.type === "tool_call").map((e: any) => [e.name, e.arguments.op])).toEqual([
    ["file", "read"], ["file", "edit"], ["file", "write"], ["file", "write"], ["file", "read"],
  ]);
  expect(resultOf(events, "r1").content[0].text).toBe("one\n");
  expect(resultOf(events, "r1").details.fileSha256).toBeString();
  expect(resultOf(events, "e1").isError).toBe(false);
  // b.txt was never read: refused by the guard, as write refuses it.
  expect(resultOf(events, "w1").isError).toBe(true);
  expect(resultOf(events, "w1").content[0].text).toBe(STALE("b.txt"));
  expect(resultOf(events, "w2").isError).toBe(false);
  // An argument of another op is refused before anything runs.
  expect(resultOf(events, "x1").isError).toBe(true);
  expect(resultOf(events, "x1").content[0].text).toBe("op read does not take content; it takes path, offset, limit.");

  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe("uno\n");
  expect(readFileSync(join(box.work, "b.txt"), "utf8")).toBe("theirs\n");
  expect(readFileSync(join(box.work, "c.txt"), "utf8")).toBe("fresh\n");
  // Checkpointed: each change a `file_changed`, by the handler that made it.
  expect(events.filter((e) => e.type === "file_changed").map((e: any) => [e.toolCallId, e.path, e.by, e.before === null])).toEqual([
    ["e1", "a.txt", "edit", false],
    ["w2", "c.txt", "write", true],
  ]);
}, 60_000);

test("file at the allow-edits level: a write and an edit go through, as write and edit do; a denied one changes nothing", async () => {
  useInterface("file");
  writeFileSync(join(box.work, "a.txt"), "one\n");
  fake.script(
    call("r1", "file", { op: "read", path: "a.txt" }),
    call("e1", "file", { op: "edit", path: "a.txt", oldText: "one", newText: "uno" }),
    call("w1", "file", { op: "write", path: "new.txt", content: "fresh\n" }),
    { chunks: ["Done."] },
  );
  const result = await box.run([...RUN, "--permissions", "allow-edits"], "change it\n", env);
  expect(result.code).toBe(0);
  expect(result.stdout).not.toContain("Allow?");
  const events = box.records()[0]!;
  expect(events.filter((e) => e.type === "permission").map((e: any) => [e.name, e.by, e.how])).toEqual([
    ["file", "read_only", "read_only"],
    ["file", "level", "level"],
    ["file", "level", "level"],
  ]);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe("uno\n");
  expect(readFileSync(join(box.work, "new.txt"), "utf8")).toBe("fresh\n");

  // At the ask level, a "no" denies the edit and nothing changes.
  fake.script(call("e2", "file", { op: "edit", path: "a.txt", oldText: "uno", newText: "eins" }), { chunks: ["Left it."] });
  const asked = await box.run(RUN, "change it again\nn\n", env);
  expect(asked.code).toBe(0);
  const denied = box.records().flat().find((e) => e.type === "permission" && e.toolCallId === "e2") as any;
  expect([denied.name, denied.decision, denied.by]).toEqual(["file", "denied", "user"]);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe("uno\n");
}, 60_000);

test("a continued session keeps its arm, whatever tools.interface says now; the file tool's reads count for the stale-file guard", async () => {
  writeFileSync(join(box.work, "a.txt"), "one\n");
  useInterface("file");
  fake.script(call("r1", "file", { op: "read", path: "a.txt" }), { chunks: ["Read it."] });
  expect((await box.run([...RUN, "--permissions", "yolo"], "read a.txt\n", env)).code).toBe(0);
  const fileStart = startOf(box.records()[0]!);

  useInterface("default");
  // The edit needs the read the first run made: the guard's memory is rebuilt from the record's `file` calls.
  fake.script(call("e1", "file", { op: "edit", path: "a.txt", oldText: "one", newText: "uno" }), { chunks: ["Edited."] });
  const sent = fake.requests.length;
  expect((await box.run(["run", "--continue", fileStart.sessionId], "now edit it\n", env)).code).toBe(0);
  expect(fake.requests[sent]!.json.tools.map((t: any) => t.name)).toEqual(fileStart.tools.map((t: any) => t.name));
  expect(resultOf(box.records()[0]!, "e1").isError).toBe(false);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe("uno\n");

  // A short session continued under another interface sends its recorded descriptions byte for byte.
  const shortStart = startOf(await startWith("short"));
  useInterface("file");
  fake.script({ chunks: ["Again."] });
  const again = fake.requests.length;
  expect((await box.run(["run", "--continue", shortStart.sessionId], "again\n", env)).code).toBe(0);
  const tools = fake.requests[again]!.json.tools;
  expect(tools.map((t: any) => [t.name, t.description])).toEqual(shortStart.tools.map((t: any) => [t.name, t.description]));
}, 90_000);

// ---------------------------------------------------------------------- pure

test("permissions decide a file call exactly as its op's own tool, and describe it so", () => {
  const read = { op: "read", path: "a.txt" };
  const edit = { op: "edit", path: "a.txt", oldText: "x", newText: "y" };
  const write = { op: "write", path: "a.txt", content: "z" };
  for (const level of ["ask", "allow-edits", "yolo"] as const) {
    expect(decideWithoutAsking({ level }, "file", read)).toEqual(decideWithoutAsking({ level }, "read", { path: "a.txt" }));
    expect(decideWithoutAsking({ level }, "file", edit)).toEqual(decideWithoutAsking({ level }, "edit", { path: "a.txt", oldText: "x", newText: "y" }));
    expect(decideWithoutAsking({ level }, "file", write)).toEqual(decideWithoutAsking({ level }, "write", { path: "a.txt", content: "z" }));
  }
  expect(decideWithoutAsking({ level: "ask" }, "file", edit)).toBeUndefined();
  expect(decideWithoutAsking({ level: "allow-edits" }, "file", write)).toMatchObject({ decision: "allowed", how: "level" });
  // An unknown op is no tool this module knows: asked about.
  expect(decideWithoutAsking({ level: "allow-edits" }, "file", { op: "delete", path: "a.txt" })).toBeUndefined();
  expect(describeCall("file", edit)).toBe(describeCall("edit", { path: "a.txt", oldText: "x", newText: "y" }));
  expect(describeCall("file", write)).toBe(describeCall("write", { path: "a.txt", content: "z" }));
});

test("the preview rules, masking and the Inspector see a file call's op", () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `const line${i} = ${i};`).join("\n");
  const input = (toolName: string, args: unknown) => ({
    content: [{ type: "text" as const, text: lines }],
    isError: false,
    toolName,
    args,
    cap: 30_000,
    stored: { sha256: "0".repeat(64), chars: lines.length, path: "out.txt" },
  });
  // A whole-file read gets the outline, as read's does; a ranged one is not.
  expect(choose(input("read", { path: "big.ts" }), DEFAULT_PREVIEW_RULES).shown.rule).toBe("outline");
  expect(choose(input("file", { op: "read", path: "big.ts" }), DEFAULT_PREVIEW_RULES).shown.rule).toBe("outline");
  expect(choose(input("file", { op: "read", path: "big.ts", offset: 1, limit: 2000 }), DEFAULT_PREVIEW_RULES).shown.rule).toBe(
    choose(input("read", { path: "big.ts", offset: 1, limit: 2000 }), DEFAULT_PREVIEW_RULES).shown.rule,
  );

  expect(maskText("file", { op: "read", path: "src/a.ts" }, { chars: 1200, path: "o.txt" })).toBe("[Output of file read src/a.ts, 1,200 characters, not resent: o.txt]");

  const events = [
    { seq: 1, type: "tool_call", toolCallId: "t1", name: "file", arguments: { op: "read", path: "a.txt" } },
    { seq: 2, type: "tool_result", message: { role: "toolResult", toolCallId: "t1", toolName: "file", content: [{ type: "text", text: "one\n" }] } },
    { seq: 3, type: "tool_call", toolCallId: "t2", name: "file", arguments: { op: "edit", path: "a.txt", oldText: "one", newText: "uno" } },
    { seq: 4, type: "tool_result", message: { role: "toolResult", toolCallId: "t2", toolName: "file", content: [{ type: "text", text: "Edited a.txt." }] } },
  ] as unknown as SessionEvent[];
  const costs = toolResultCosts(events);
  expect(costs.tools.map((t) => [t.tool, t.calls.map((c) => c.subject)])).toEqual(
    expect.arrayContaining([["file read", ["a.txt"]], ["file edit", ["a.txt"]]]),
  );
});

test("compact edits and task status changes expand locally without rewriting model output", async () => {
  useInterface("compact");
  const path = "example.txt";
  const text = "first\r\n" + "middle".repeat(100) + "\r\nlast";
  const range = sha256(text).slice(0, 16) + ":2:2";
  writeFileSync(join(box.work, path), text);
  fake.script(
    call("missing", "edit", { path, range, newText: "wrong" }),
    call("show", "read", { path, offset: 2, limit: 1 }),
    call("bad", "edit", { path, range: range.slice(0, 16) + ":1:2", newText: "wrong" }),
    call("change", "edit", { path, range, newText: "short" }),
    call("stale", "edit", { path, range, newText: "wrong" }),
    call("plan", "tasks", { items: [{ content: "First", status: "in_progress" }, { content: "Next", status: "pending" }] }),
    call("invalid", "tasks", { statuses: "d" }),
    call("progress", "tasks", { statuses: "dw" }),
    { chunks: ["Done."] },
  );
  const result = await box.run([...RUN, "--permissions", "allow-edits"], "update\n", env);
  expect(result.code).toBe(0);
  const events = box.records()[0]!;
  expect(resultOf(events, "show").content[0].text).toContain("snapshot " + range.slice(0, 16));
  for (const id of ["missing", "bad", "stale", "invalid"]) expect(resultOf(events, id).isError).toBe(true);
  expect(resultOf(events, "change").isError).toBe(false);
  expect(readFileSync(join(box.work, path), "utf8")).toBe("first\r\nshort\r\nlast");
  expect(events.filter(e => e.type === "file_changed")).toHaveLength(1);
  expect(events.find(e => e.type === "tool_call" && e.toolCallId === "change")!.arguments).toEqual({ path, oldText: "middle".repeat(100), newText: "short" });
  expect(resultOf(events, "progress").details.items).toEqual([{ content: "First", status: "done" }, { content: "Next", status: "in_progress" }]);
  expect(resultOf(events, "plan").details.items[0].status).toBe("in_progress");
  const generated = events.flatMap(e => e.type === "assistant_message" ? (e.message as any).content : [])
    .find(part => part.type === "toolCall" && part.id === "change");
  expect(generated.arguments).toEqual({ path, range, newText: "short" });
  const exact = { path, oldText: "middle".repeat(100), newText: "short" };
  expect(JSON.stringify(generated.arguments).length).toBeLessThan(JSON.stringify(exact).length / 4);
  expect(JSON.stringify(fake.requests.at(-1)!.json.messages)).toContain(range);
}, 30_000);

test("a compact read's snapshot footer is reproduced by replay from the record and stored output", async () => {
  useInterface("compact");
  const path = "example.ts";
  writeFileSync(join(box.work, path), Array.from({ length: 50 }, (_, i) => `export const n${i} = ${i};`).join("\n"));
  fake.script(call("ranged", "read", { path, offset: 10, limit: 5 }), call("whole", "read", { path }), { chunks: ["Done."] });
  const result = await box.run(RUN, "look\n", env);
  expect(result.code).toBe(0);
  const events = box.records()[0]!;
  const ranged = resultOf(events, "ranged");
  expect(ranged.details.shown.rule).toBe("whole");
  expect(ranged.content[0].text).toMatch(/\n\[snapshot [a-f0-9]{16}\]$/);
  const sessionId = String(startOf(events).sessionId);
  const store = new FileOutputStore(join(box.home, "sessions", `${sessionId}.outputs`));
  expect(replay(events, store).verification.notReproduced).toEqual([]);
}, 30_000);

test("a compact range with overlapping matches must not edit the wrong occurrence", async () => {
  useInterface("compact");
  const path = "repeated.txt", text = "a\na\na";
  writeFileSync(join(box.work, path), text);
  fake.script(call("show", "read", { path, offset: 1 }),
    call("edit", "edit", { path, range: sha256(text).slice(0, 16) + ":2:3", newText: "b" }), { chunks: ["Stopped."] });
  await box.run([...RUN, "--permissions", "allow-edits"], "update\n", env);
  expect(readFileSync(join(box.work, path), "utf8")).toBe(text);
  expect(resultOf(box.records()[0]!, "edit").isError).toBe(true);
});

test("compact selectors require normal edit approval, with actual old text in the question", async () => {
  useInterface("compact");
  const path = "code.txt", text = "old content\n";
  writeFileSync(join(box.work, path), text);
  fake.script(call("show", "read", { path, offset: 1 }),
    call("edit", "edit", { path, range: sha256(text).slice(0, 16) + ":1:1", newText: "new" }), { chunks: ["Stopped."] });
  const result = await box.run(RUN, "update\nn\n", env);
  expect(result.stdout).toContain("Permission needed to edit code.txt, replacing:");
  expect(result.stdout).toContain("old content");
  expect(readFileSync(join(box.work, path), "utf8")).toBe(text);
  expect(resultOf(box.records()[0]!, "edit").isError).toBe(true);
});

test("compact plan accepts whitespace between codes without changing task order or replay", async () => {
  useInterface("compact");
  const items = Array.from({ length: 8 }, (_, i) => ({ content: `Task ${i + 1}`, status: "pending" }));
  const statuses = "ddd wpppp";
  fake.script(
    call("empty", "tasks", { statuses }),
    call("initial", "tasks", { items }),
    call("mixed", "tasks", { items, statuses }),
    call("short", "tasks", { statuses: "ddd wppp" }),
    call("bad", "tasks", { statuses: "ddd xpppp" }),
    call("spaced", "tasks", { statuses }),
    call("padded", "tasks", { statuses: "\tddd\nwpppp\r\n" }),
    { chunks: ["Done."] },
  );
  expect((await box.run([...RUN, "--permissions", "allow-edits"], "plan\n", env)).code).toBe(0);
  const events = box.records()[0]!;
  for (const id of ["empty", "mixed", "short", "bad"]) expect(resultOf(events, id).isError).toBe(true);
  for (const id of ["spaced", "padded"]) {
    const result = resultOf(events, id);
    expect(result.isError).toBe(false);
    expect(result.details.items).toEqual(items.map((item, i) => ({ ...item, status: i < 3 ? "done" : i === 3 ? "in_progress" : "pending" })));
  }
  const generated = events.flatMap(e => e.type === "assistant_message" ? (e.message as any).content : [])
    .find(part => part.type === "toolCall" && part.id === "spaced");
  expect(generated.arguments).toEqual({ statuses });
}, 30000);
