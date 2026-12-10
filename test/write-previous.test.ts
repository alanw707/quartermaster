import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { exchange } from "../src/exchange.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * A `write` carries what its file held before (ticket 09), for the app's
 * diff: on the record's `tool_call` event and so on the exchange, never in a
 * message. The requests sent are unchanged and still rebuild from the record.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "allow-edits"];

let fake: FakeProvider;
let box: Sandbox;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  await fake.stop();
  box.cleanup();
});

/** Run one turn of writes and return the session's id, its record's `tool_call` events and its exchange's `tool_call` items. */
async function writes(files: { path: string; content: string }[], extra: string[] = []) {
  fake.script(
    ...files.map((input, i) => ({ chunks: [], toolUse: { id: `call_${i}`, name: "write", input } })),
    { chunks: ["Written."] },
  );
  const result = await box.run([...RUN, ...extra], "write them\n", { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  const events = box.records()[0]!;
  return {
    id: basename(box.recordFiles()[0]!, ".jsonl"),
    calls: events.filter((e) => e.type === "tool_call"),
    items: exchange(events).filter((i) => i.kind === "tool_call"),
  };
}

test("a write over an existing file records its old content; a new file records null; neither reaches the model", async () => {
  writeFileSync(join(box.work, "old.txt"), "one\ntwo\n");
  const { id, calls, items } = await writes([
    { path: "old.txt", content: "one\nTWO\n" },
    { path: "new.txt", content: "fresh\n" },
  ]);

  expect(calls.map((c) => c.previous)).toEqual([{ text: "one\ntwo\n" }, null]);
  expect(items.map((i) => (i as { previous?: unknown }).previous)).toEqual([{ text: "one\ntwo\n" }, null]);

  // The old content is in no request: not in the bytes the provider got, and every request still verifies.
  expect(fake.requests).toHaveLength(3);
  for (const [i, received] of fake.requests.entries()) {
    expect(new TextDecoder().decode(received.bytes)).not.toContain("one\\ntwo");
    const rebuilt = await box.run(["request", id, String(i + 1)]);
    expect(rebuilt.code).toBe(0);
    expect(rebuilt.stdout).toBe(new TextDecoder().decode(received.bytes));
    expect(rebuilt.stderr).toContain("Verified");
  }
}, 30_000);

test("a file over the tool output cap is not carried, only said to be too large", async () => {
  writeFileSync(join(box.work, "big.txt"), "x".repeat(600));
  writeFileSync(join(box.work, "huge.txt"), "y".repeat(5000));
  const { calls } = await writes(
    [
      { path: "big.txt", content: "small" },
      { path: "huge.txt", content: "small" },
    ],
    ["--tool-output-cap", "500"],
  );
  expect(calls.map((c) => c.previous)).toEqual([
    { omitted: "too_large", chars: 600 },
    // Past four bytes a character of the cap, the file is not even read.
    { omitted: "too_large", bytes: 5000 },
  ]);
}, 30_000);

test("a write to a folder or outside the session's folder carries nothing", async () => {
  mkdirSync(join(box.work, "dir"));
  const { calls } = await writes([
    { path: "dir", content: "x" },
    { path: "../outside.txt", content: "x" },
  ]);
  expect(calls.map((c) => "previous" in c)).toEqual([false, false]);
}, 30_000);
