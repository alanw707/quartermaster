import { sha256 } from "../src/checkpoints/store.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileOutputStore } from "../src/context/output-store.ts";
import { replay } from "../src/context/replay.ts";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"];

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
const resultOf = (events: SessionEvent[], id: string) => (events.find((e) => e.type === "tool_result" && (e.message as any).toolCallId === id)!.message as any);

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
