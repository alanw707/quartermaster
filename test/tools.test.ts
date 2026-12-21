import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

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

/** The tool results the model was sent in a request, as the fake provider received them. */
function toolResultsIn(request: { json: any }): { id: string; text: string; isError: boolean }[] {
  const results = [];
  for (const message of request.json.messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "tool_result") continue;
      const text = typeof block.content === "string" ? block.content : block.content.map((c: any) => c.text ?? "").join("");
      results.push({ id: block.tool_use_id as string, text: text as string, isError: block.is_error === true });
    }
  }
  return results;
}

test("a read call returns the file to the model and the turn continues to a final reply", async () => {
  writeFileSync(join(box.work, "notes.txt"), "the secret word is heron\n");
  fake.script(
    { chunks: ["Let me look."], toolUse: { id: "toolu_read_1", name: "read", input: { path: "notes.txt" } } },
    { chunks: ["The word is heron."] },
  );

  const result = await box.run(RUN, "what is the secret word?\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Let me look.");
  expect(result.stdout).toContain("The word is heron.");
  expect(fake.requests).toHaveLength(2);
  expect(toolResultsIn(fake.requests[1]!)).toEqual([
    { id: "toolu_read_1", text: "the secret word is heron\n", isError: false },
  ]);
});

test("the tool call and its result are in the session record before the next request is sent", async () => {
  writeFileSync(join(box.work, "notes.txt"), "recorded content");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_read_1", name: "read", input: { path: "notes.txt" } } },
    { chunks: ["Done."], holdLast: true },
  );

  const child = box.spawn(RUN, env);
  child.stdin.write("read it\n");
  child.stdin.end();
  // The second request has arrived and its reply is held back, so whatever
  // is in the record now was written before that request was answered.
  while (fake.requests.length < 2) await Bun.sleep(20);
  const during = box.records()[0]!;
  fake.release();
  expect(await child.exited).toBe(0);

  expect(during.map((e) => e.type)).toEqual([
    "session_start", "workspace", "user_message", "block", "block", "block", "request", "assistant_message", "tool_call", "permission", "tool_result",
    "block", "block", "request",
  ]);
  const call = during.find((e) => e.type === "tool_call") as any;
  expect(call.toolCallId).toBe("toolu_read_1");
  expect(call.name).toBe("read");
  expect(call.arguments).toEqual({ path: "notes.txt" });
  const outcome = during.find((e) => e.type === "tool_result") as any;
  expect(outcome.message.role).toBe("toolResult");
  expect(outcome.message.toolCallId).toBe("toolu_read_1");
  expect(outcome.message.isError).toBe(false);
  expect(outcome.message.content[0].text).toBe("recorded content");

  expect(box.records()[0]!.map((e) => e.type).filter((t) => t !== "block" && t !== "request")).toEqual([
    "session_start", "workspace", "user_message", "assistant_message", "tool_call", "permission", "tool_result", "assistant_message", "turn_usage", "session_end",
  ]);
  // A read is recorded as decided too: allowed, as a tool that changes nothing.
  expect(box.records()[0]!.find((e) => e.type === "permission")).toMatchObject({ name: "read", decision: "allowed", by: "read_only", how: "read_only" });
});

test("every request carries the same fixed tool set, before and after a tool is used", async () => {
  fake.script(
    { chunks: [], toolUse: { name: "write", input: { path: "new.txt", content: "x" } } },
    { chunks: ["Written."] },
    { chunks: ["Still here."] },
  );

  // The "y" answers the permission prompt for the write (ticket 04).
  const result = await box.run([...RUN, "--permissions", "ask"], "write a file\ny\nand again\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(3);
  const sent = fake.requests.map((r) => JSON.stringify(r.json.tools));
  expect(fake.requests[0]!.json.tools.map((t: any) => t.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"]);
  expect(sent[1]).toBe(sent[0]!);
  expect(sent[2]).toBe(sent[0]!);

  const [outcome] = toolResultsIn(fake.requests[1]!);
  expect(outcome!.isError).toBe(false);
  expect(existsSync(join(box.work, "new.txt"))).toBe(true);

  const start = box.records()[0]![0] as any;
  expect(start.tools.map((t: any) => t.name)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"]);
  expect(start.tools[0].description).toBe(fake.requests[0]!.json.tools[0].description);
});

test("a file above the cap is shown by its start and its end, and the model is told its size", async () => {
  writeFileSync(join(box.work, "big.txt"), "a".repeat(100) + "b".repeat(900));
  fake.script({ chunks: [], toolUse: { name: "read", input: { path: "big.txt" } } }, { chunks: ["Big file."] });

  const result = await box.run([...RUN, "--tool-output-cap", "100"], "read big.txt\n", env);

  expect(result.code).toBe(0);
  const [outcome] = toolResultsIn(fake.requests[1]!);
  expect(outcome!.isError).toBe(false);
  // One line of 1,000 characters: the cap is shared by its two ends (milestone seven, ticket 06).
  expect(outcome!.text.startsWith("a".repeat(50) + "\n[... 900 characters not shown ...]\n" + "b".repeat(50))).toBe(true);
  expect(outcome!.text).toContain("[Too long to return whole: big.txt has 1 line, 1,000 characters.");
  expect(outcome!.text).toContain("Read a range with offset and limit");

  const events = box.records()[0]!;
  expect((events[0] as any).toolOutputCap).toBe(100);
  const recorded = events.find((e) => e.type === "tool_result") as any;
  expect(recorded.message.content[0].text).toBe(outcome!.text);
  expect(recorded.message.details.cut).toEqual({ totalChars: 1000, keptChars: 100 });
});

test("output under the cap reaches the model untouched", async () => {
  writeFileSync(join(box.work, "small.txt"), "c".repeat(100));
  fake.script({ chunks: [], toolUse: { name: "read", input: { path: "small.txt" } } }, { chunks: ["Small file."] });

  await box.run([...RUN, "--tool-output-cap", "100"], "read small.txt\n", env);

  expect(toolResultsIn(fake.requests[1]!)[0]!.text).toBe("c".repeat(100));
});

test("reading a missing file returns an error to the model and the session carries on", async () => {
  fake.script(
    { chunks: [], toolUse: { name: "read", input: { path: "nope.txt" } } },
    { chunks: ["That file is missing."] },
    { chunks: ["Next turn works."] },
  );

  const result = await box.run(RUN, "read nope.txt\nhello again\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("That file is missing.");
  expect(result.stdout).toContain("Next turn works.");
  const [outcome] = toolResultsIn(fake.requests[1]!);
  expect(outcome!.isError).toBe(true);
  expect(outcome!.text).toContain("nope.txt");
  expect(outcome!.text).toContain("not found");
  const recorded = box.records()[0]!.find((e) => e.type === "tool_result") as any;
  expect(recorded.message.isError).toBe(true);
  expect(box.records()[0]!.at(-1)!.type).toBe("session_end");
});

test("the read tool stays inside the session's folder", async () => {
  writeFileSync(join(box.home, "outside.txt"), "not for the model");
  fake.script({ chunks: [], toolUse: { name: "read", input: { path: "../home/outside.txt" } } }, { chunks: ["Refused."] });

  await box.run(RUN, "read outside\n", env);

  const [outcome] = toolResultsIn(fake.requests[1]!);
  expect(outcome!.isError).toBe(true);
  expect(outcome!.text).not.toContain("not for the model");
  expect(outcome!.text).toContain("outside the session's folder");
});
