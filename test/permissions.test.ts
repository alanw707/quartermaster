import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"];
const ALLOW_EDITS = [...RUN, "--permissions", "allow-edits"];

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

const permissions = () => box.records()[0]!.filter((e) => e.type === "permission") as any[];
const userTexts = () => box.records()[0]!.filter((e) => e.type === "user_message").map((e: any) => typeof e.message.content === "string" ? e.message.content : e.message.content.map((p: any) => p.text).join(""));

test("an approved write shows what will be written, creates the file and is recorded as allowed", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "sub/new.txt", content: "fresh content\n" } } },
    { chunks: ["Written."] },
  );

  const result = await box.run(RUN, "make the file\ny\n", env);

  expect(result.code).toBe(0);
  expect(readFileSync(join(box.work, "sub", "new.txt"), "utf8")).toBe("fresh content\n");
  // The developer saw the path and the content before answering.
  const asked = result.stdout.slice(0, result.stdout.indexOf("Allow?"));
  expect(asked).toContain("sub/new.txt");
  expect(asked).toContain("fresh content");
  expect(result.stdout).toContain("Written.");

  const [outcome] = toolResultsIn(fake.requests[1]!);
  expect(outcome!.isError).toBe(false);

  const events = box.records()[0]!;
  expect((events[0] as any).permissionLevel).toBe("ask");
  expect(events.map((e) => e.type).filter((t) => !["block", "request", "turn_usage"].includes(t))).toEqual([
    "session_start", "workspace", "user_message", "assistant_message", "tool_call", "permission", "file_changed", "tool_result", "assistant_message", "session_end",
  ]);
  expect(permissions()).toHaveLength(1);
  expect(permissions()[0]).toMatchObject({ toolCallId: "toolu_w1", name: "write", decision: "allowed", by: "user" });
  // The answer was not taken as a turn.
  expect(userTexts()).toEqual(["make the file"]);
});

test("a denied write tells the model, is recorded as denied and changes nothing on disk", async () => {
  writeFileSync(join(box.work, "keep.txt"), "original");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "keep.txt", content: "overwritten" } } },
    { chunks: ["I will try another way."] },
  );

  const result = await box.run(RUN, "overwrite it\nn\n", env);

  expect(result.code).toBe(0);
  expect(readFileSync(join(box.work, "keep.txt"), "utf8")).toBe("original");
  expect(result.stdout).toContain("I will try another way.");

  const [outcome] = toolResultsIn(fake.requests[1]!);
  expect(outcome!.id).toBe("toolu_w1");
  expect(outcome!.isError).toBe(true);
  expect(outcome!.text).toContain("denied by user");

  expect(permissions()).toHaveLength(1);
  expect(permissions()[0]).toMatchObject({ toolCallId: "toolu_w1", name: "write", decision: "denied", by: "user" });
  const recorded = box.records()[0]!.find((e) => e.type === "tool_result") as any;
  expect(recorded.message.isError).toBe(true);
  expect(recorded.message.content[0].text).toContain("denied by user");
});

test("at the second level an edit proceeds without asking and the level is in the record", async () => {
  writeFileSync(join(box.work, "code.txt"), "one\ntwo\nthree\n");
  fake.script(
    // Read first: the stale-file guard refuses an edit of a file the session never read.
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "code.txt" } } },
    { chunks: [], toolUse: { id: "toolu_e1", name: "edit", input: { path: "code.txt", oldText: "two", newText: "2 $& $1" } } },
    { chunks: ["Edited."] },
    { chunks: ["Second turn."] },
  );

  // No answer is given: the second line is a turn of its own.
  const result = await box.run(ALLOW_EDITS, "change two\nnext question\n", env);

  expect(result.code).toBe(0);
  expect(readFileSync(join(box.work, "code.txt"), "utf8")).toBe("one\n2 $& $1\nthree\n");
  expect(result.stdout).not.toContain("Allow?");
  expect(toolResultsIn(fake.requests[2]!).at(-1)!.isError).toBe(false);
  expect(fake.requests).toHaveLength(4);
  expect(userTexts()).toEqual(["change two", "next question"]);

  expect((box.records()[0]![0] as any).permissionLevel).toBe("allow-edits");
  expect(permissions().filter((p: any) => p.name === "edit")).toHaveLength(1);
  expect(permissions().find((p: any) => p.name === "edit")).toMatchObject({ toolCallId: "toolu_e1", name: "edit", decision: "allowed", by: "level" });
});

test("an approved command runs in PowerShell in the session's folder and returns output and exit code", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_s1", name: "shell", input: { command: "Set-Content -Path made.txt -Value 'by the shell'; Write-Output \"sum $(2 + 3)\"; exit 3" } } },
    { chunks: ["Ran it."] },
  );

  const result = await box.run(RUN, "run it\ny\n", env);

  expect(result.code).toBe(0);
  // The developer saw the command before answering.
  expect(result.stdout.slice(0, result.stdout.indexOf("Allow?"))).toContain("Set-Content -Path made.txt");
  expect(readFileSync(join(box.work, "made.txt"), "utf8").trim()).toBe("by the shell");

  const [outcome] = toolResultsIn(fake.requests[1]!);
  expect(outcome!.isError).toBe(false);
  expect(outcome!.text).toContain("sum 5");
  expect(outcome!.text).toContain("Exit code: 3");

  expect(permissions()[0]).toMatchObject({ toolCallId: "toolu_s1", name: "shell", decision: "allowed", by: "user" });
  const recorded = box.records()[0]!.find((e) => e.type === "tool_result") as any;
  expect(recorded.message.details.exitCode).toBe(3);
  expect(recorded.message.content[0].text).toBe(outcome!.text);
  expect((box.records()[0]![0] as any).shell).toMatch(/pwsh|powershell/);
}, 30_000);

test("at the second level a command still asks, and a denied command does not run", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_s1", name: "shell", input: { command: "Set-Content -Path made.txt -Value x" } } },
    { chunks: ["Not run."] },
  );

  const result = await box.run(ALLOW_EDITS, "run it\nn\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Allow?");
  expect(existsSync(join(box.work, "made.txt"))).toBe(false);
  expect(toolResultsIn(fake.requests[1]!)[0]!.text).toContain("denied by user");
  expect(permissions()[0]).toMatchObject({ name: "shell", decision: "denied", by: "user" });
});

test("shell output is subject to the output cap, and the exit code survives the cut", async () => {
  fake.script(
    { chunks: [], toolUse: { name: "shell", input: { command: "Write-Output ('z' * 5000)" } } },
    { chunks: ["Long."] },
  );

  await box.run([...RUN, "--tool-output-cap", "200"], "run it\nyes\n", env);

  const [outcome] = toolResultsIn(fake.requests[1]!);
  expect(outcome!.text.startsWith("Exit code: 0")).toBe(true);
  expect(outcome!.text).toContain("[Output shortened: this is its start and its end; it has");
  expect(outcome!.text).not.toContain("z".repeat(201));
}, 30_000);

test("an edit fails clearly when the text to replace is not found, and leaves the file alone", async () => {
  writeFileSync(join(box.work, "code.txt"), "one\ntwo\n");
  fake.script(
    // Read first: the stale-file guard refuses an edit of a file the session never read.
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "code.txt" } } },
    { chunks: [], toolUse: { name: "edit", input: { path: "code.txt", oldText: "four", newText: "4" } } },
    { chunks: ["Not there."] },
  );

  await box.run(RUN, "change four\ny\n", env);

  const outcome = toolResultsIn(fake.requests[2]!).at(-1);
  expect(outcome!.isError).toBe(true);
  expect(outcome!.text).toContain("not found");
  expect(outcome!.text).toContain("code.txt");
  expect(readFileSync(join(box.work, "code.txt"), "utf8")).toBe("one\ntwo\n");
});

test("an edit of text that occurs more than once is refused", async () => {
  writeFileSync(join(box.work, "code.txt"), "same\nsame\n");
  fake.script(
    // Read first: the stale-file guard refuses an edit of a file the session never read.
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "code.txt" } } },
    { chunks: [], toolUse: { name: "edit", input: { path: "code.txt", oldText: "same", newText: "other" } } },
    { chunks: ["Ambiguous."] },
  );

  await box.run(ALLOW_EDITS, "change it\n", env);

  const outcome = toolResultsIn(fake.requests[2]!).at(-1);
  expect(outcome!.isError).toBe(true);
  expect(outcome!.text).toContain("2 times");
  expect(readFileSync(join(box.work, "code.txt"), "utf8")).toBe("same\nsame\n");
});

test("the session carries on after a prompt: the line after the answer is the next turn", async () => {
  fake.script(
    { chunks: [], toolUse: { name: "write", input: { path: "a.txt", content: "a" } } },
    { chunks: ["Done."] },
    { chunks: ["Second reply."] },
  );

  const result = await box.run(RUN, "write a\ny\nand then?\n", env);

  expect(result.stdout).toContain("Second reply.");
  expect(fake.requests).toHaveLength(3);
  expect(userTexts()).toEqual(["write a", "and then?"]);
});

test("a prompt left unanswered because input ended counts as denied", async () => {
  fake.script(
    { chunks: [], toolUse: { name: "write", input: { path: "a.txt", content: "a" } } },
    { chunks: ["Denied then."] },
  );

  const result = await box.run(RUN, "write a\n", env);

  expect(result.code).toBe(0);
  expect(existsSync(join(box.work, "a.txt"))).toBe(false);
  expect(permissions()[0]).toMatchObject({ decision: "denied", by: "end_of_input" });
  expect(box.records()[0]!.at(-1)!.type).toBe("session_end");
});

test("a read never asks, and a write outside the session's folder is refused", async () => {
  writeFileSync(join(box.work, "notes.txt"), "hello");
  fake.script(
    { chunks: [], toolUse: { name: "read", input: { path: "notes.txt" } } },
    { chunks: [], toolUse: { name: "write", input: { path: "../home/escaped.txt", content: "x" } } },
    { chunks: ["Refused."] },
  );

  const result = await box.run(ALLOW_EDITS, "go\n", env);

  expect(result.stdout).not.toContain("Allow?");
  expect(toolResultsIn(fake.requests[1]!)[0]!.text).toBe("hello");
  const outcome = toolResultsIn(fake.requests[2]!)[1]!;
  expect(outcome.isError).toBe(true);
  expect(outcome.text).toContain("outside the session's folder");
  expect(existsSync(join(box.home, "escaped.txt"))).toBe(false);
  // The read was allowed as read-only, unasked; the write was allowed by the level, and then refused by the tool.
  expect(permissions().map((p) => [p.name, p.how])).toEqual([["read", "read_only"], ["write", "level"]]);
});

test("an unknown permission level is rejected before the session starts", async () => {
  const result = await box.run([...RUN, "--permissions", "anything"], "hello\n", env);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("allow-edits");
  expect(fake.requests).toHaveLength(0);
});
