import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN_PROMPTS, normalizeText } from "../src/prompts.ts";
import { textOf } from "../src/message-text.ts";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * The task list and planning (milestone five, ticket 07): the built-in `tasks`
 * extension, through `qm run` against the fake provider. Its tool is sent in
 * full and never asks; a turn that ends with tasks open and no tool calls gets
 * one recorded reminder; a session started from a Handoff starts with the
 * open tasks. The sandbox's cleanup runs the hash and rebuild checks on every
 * record these tests make.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
/** The default permission level, "ask": a call that needed permission would be asked about. */
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"];
const HANDOFF = "## Goal\nRename the widget.\n\n## Next steps\nRename it.";
/** Answers to the four start questions that keep every default. */
const DEFAULTS = "\n\n\n\n";

const PLAN = [
  { content: "Find the widget", status: "done" },
  { content: "Rename it", status: "in_progress" },
  { content: "Run the tests", status: "pending" },
];
const ALL_DONE = PLAN.map((item) => ({ ...item, status: "done" }));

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

const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];
const tasksCall = (id: string, items: unknown) => ({ chunks: [], toolUse: { id, name: "tasks", input: { items } } });
/** Each user message the record holds: its text and the fields beside it. */
const users = (events: SessionEvent[]) =>
  ofType(events, "user_message").map(({ message, seq: _s, time: _t, type: _y, ...rest }) => ({ text: textOf(message.content), ...rest }));
/** The texts of a request's messages that are the user's own words (not tool results). */
const userTexts = (index: number) =>
  (fake.requests[index]!.json.messages as any[])
    .filter((m) => m.role === "user")
    .flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((p: any) => p.type === "text").map((p: any) => p.text)));
const reminder = () => normalizeText(BUILTIN_PROMPTS["TASKS-REMINDER.md"]!);

test("the fake provider calls tasks: the tool is in the first request's definitions, from its prompt file, and calls never prompt", async () => {
  fake.script(tasksCall("toolu_t1", PLAN), tasksCall("toolu_t2", ALL_DONE), { chunks: ["Done."] });
  const result = await box.run(RUN, "rename the widget\n", env);
  expect(result.code).toBe(0);

  // Sent in full from the first request, its description the prompt file's text.
  const tools = fake.requests[0]!.json.tools as any[];
  const tasks = tools.find((tool) => tool.name === "tasks");
  expect(tasks).toBeDefined();
  expect(tasks.description).toBe(normalizeText(BUILTIN_PROMPTS["tools/tasks.md"]!));
  expect(tasks.input_schema.properties.items.items.properties.status.enum).toEqual(["pending", "in_progress", "done"]);
  // Nothing else is behind a lookup here, so there is none.
  expect(tools.map((tool) => tool.name)).not.toContain("tool_search");

  const events = box.records()[0]!;
  // Never asked: both calls allowed as read-only, with no question put.
  expect(result.stdout + result.stderr).not.toContain("Allow?");
  const permissions = ofType(events, "permission");
  expect(permissions).toHaveLength(2);
  for (const permission of permissions) expect(permission).toMatchObject({ name: "tasks", decision: "allowed", how: "read_only" });
  // The result is the list as the model set it.
  const results = ofType(events, "tool_result");
  expect(results[0].message.isError).toBe(false);
  expect(textOf(results[0].message.content)).toContain("[in progress] Rename it");
  // The prompt files the extension read are recorded with the session's other prompts.
  const start = ofType(events, "session_start")[0];
  expect(start.prompts).toMatchObject({ "tools/tasks.md": "builtin", "TASKS-REMINDER.md": "builtin", "TASKS-HANDOFF.md": "builtin" });
  expect(start.extensions.map((e: any) => e.name)).toContain("tasks");
  expect(start.settings.tools.core).toContain("tasks");
  expect(start.systemPrompt).not.toContain("task list");
  expect(tasks.description).toContain("when progress tracking helps");
});

test("a turn ending with open tasks and no tool calls gets one reminder, recorded by the extension, never twice in a row", async () => {
  fake.script(
    // Turn 1 sets the plan: a tool call, so no reminder.
    tasksCall("toolu_t1", PLAN),
    { chunks: ["Planned."] },
    // Turn 2 makes no tool call with tasks open: a reminder, sent before the next message.
    { chunks: ["Shall I go on?"] },
    // Turn 3 makes none either: no second reminder in a row.
    { chunks: ["Still waiting."] },
    // Turn 4.
    { chunks: ["Ok."] },
  );
  const result = await box.run(RUN, "rename the widget\nhello\nyes\nand?\n", env);
  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(5);

  const events = box.records()[0]!;
  expect(users(events)).toEqual([
    { text: "rename the widget" },
    { text: "hello" },
    { text: reminder(), by: "tasks", delivery: "nextTurn" },
    { text: "yes" },
    { text: "and?" },
  ]);
  // The reminder reaches the model before the developer's message, and only once.
  expect(userTexts(3).slice(-2)).toEqual([reminder(), "yes"]);
  expect(userTexts(4).filter((text) => text === reminder())).toHaveLength(1);
});

test("a turn that worked after its last tasks call and ended with tasks open gets a reminder", async () => {
  // The record that found it: the model planned, read and searched, then stopped with every task still open.
  writeFileSync(join(box.work, "widget.ts"), "export const widget = 1;\n");
  fake.script(tasksCall("toolu_t1", PLAN), { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "widget.ts" } } }, { chunks: ["Read it."] }, { chunks: ["Ok."] });
  const result = await box.run(RUN, "rename the widget\nwhat next?\n", env);
  expect(result.code).toBe(0);
  expect(users(box.records()[0]!)).toEqual([{ text: "rename the widget" }, { text: reminder(), by: "tasks", delivery: "nextTurn" }, { text: "what next?" }]);
});

test("no reminder when every task is done, or when a turn made tool calls", async () => {
  fake.script(tasksCall("toolu_t1", ALL_DONE), { chunks: ["All done."] }, { chunks: ["Nothing left."] }, { chunks: ["Bye."] });
  const result = await box.run(RUN, "rename the widget\nanything?\nbye\n", env);
  expect(result.code).toBe(0);
  expect(users(box.records()[0]!).filter((user) => user.by === "tasks")).toEqual([]);
});

test("a session from a Handoff starts with the open tasks message; the first session's last list is the one carried", async () => {
  fake.script(
    tasksCall("toolu_t1", ALL_DONE),
    tasksCall("toolu_t2", PLAN),
    { chunks: ["Found it."] },
    { chunks: [HANDOFF] },
    // The started session's first turn.
    { chunks: ["Renaming."] },
  );
  const result = await box.run(RUN, `find the widget\n/handoff\ns\n${DEFAULTS}`, env);
  expect(result.code).toBe(0);

  const records = box.records();
  const next = records.find((events) => events.some((e) => e.type === "started_from"))!;
  expect(next).toBeDefined();
  const carried = users(next)[0]!;
  expect(carried).toMatchObject({ by: "tasks", delivery: "nextTurn" });
  // The open tasks, with their state; a task already done is not carried.
  expect(carried.text).toContain("[in progress] Rename it");
  expect(carried.text).toContain("[pending] Run the tests");
  expect(carried.text).not.toContain("Find the widget");
  // Sent in the started session's first request, before the Handoff.
  const first = userTexts(4);
  expect(first).toEqual([carried.text, HANDOFF]);
});

test("a session from a Handoff whose earlier session left no open tasks starts with no tasks message", async () => {
  fake.script(tasksCall("toolu_t1", ALL_DONE), { chunks: ["Found it."] }, { chunks: [HANDOFF] }, { chunks: ["Renaming."] });
  const result = await box.run(RUN, `find the widget\n/handoff\ns\n${DEFAULTS}`, env);
  expect(result.code).toBe(0);
  const next = box.records().find((events) => events.some((e) => e.type === "started_from"))!;
  expect(users(next).filter((user) => user.by === "tasks")).toEqual([]);
});

test("the project's prompt files replace the tool's description and the reminder, and are listed as project files", async () => {
  const prompts = join(box.work, ".quartermaster", "prompts");
  mkdirSync(join(prompts, "tools"), { recursive: true });
  writeFileSync(join(prompts, "tools", "tasks.md"), "Keep a plan.\n");
  writeFileSync(join(prompts, "TASKS-REMINDER.md"), "Tasks are open.\n");
  fake.script(tasksCall("toolu_t1", PLAN), { chunks: ["Planned."] }, { chunks: ["Hm."] }, { chunks: ["Ok."] });
  const result = await box.run(RUN, "plan\nhello\nyes\n", env);
  expect(result.code).toBe(0);

  expect((fake.requests[0]!.json.tools as any[]).find((tool) => tool.name === "tasks").description).toBe("Keep a plan.");
  const events = box.records()[0]!;
  expect(users(events).find((user) => user.by === "tasks")?.text).toBe("Tasks are open.");
  const start = ofType(events, "session_start")[0];
  expect(start.prompts["tools/tasks.md"]).toBe(join(prompts, "tools", "tasks.md"));
  expect(start.projectFiles).toEqual(expect.arrayContaining([".quartermaster/prompts/tools/tasks.md", ".quartermaster/prompts/TASKS-REMINDER.md"]));
});

test("extensions.off can switch the task list off: no tool, no extension", async () => {
  mkdirSync(join(box.home), { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ extensions: { off: ["example", "tasks"] } }));
  fake.script({ chunks: ["Hi."] });
  const result = await box.run(RUN, "hello\n", env);
  expect(result.code).toBe(0);
  expect((fake.requests[0]!.json.tools as any[]).map((tool) => tool.name)).not.toContain("tasks");
  expect(ofType(box.records()[0]!, "session_start")[0].systemPrompt).not.toContain("task list");
  expect(ofType(box.records()[0]!, "session_start")[0].extensions.map((e: any) => e.name)).not.toContain("tasks");
});
