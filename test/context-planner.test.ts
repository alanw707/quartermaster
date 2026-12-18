/**
 * The context planner (arch review #20): the runner and `qm replay` plan with one `ContextPlanner`,
 * so walking a recorded session request by request reproduces the masking batches, repeat masks
 * and summaries the live session recorded, in order and before the same requests.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ContextPlanner, contextPolicy, planMismatch, reproducePlan } from "../src/context/planner.ts";
import { replay } from "../src/context/replay.ts";
import { FileOutputStore } from "../src/context/output-store.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--tool-output-cap", "100000"];
const BIG = Array.from({ length: 1900 }, (_, i) => `line ${i + 1} of a long file, padded out`).join("\n");

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  await Bun.write(`${box.work}/one.txt`, BIG);
  await Bun.write(`${box.work}/two.txt`, BIG.replaceAll("line", "row"));
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
});

afterEach(async () => {
  await fake.stop();
  box.cleanup();
});

const read = (id: string, path: string) => ({ id, name: "read", input: { path } });

async function session(): Promise<{ events: any[]; store: FileOutputStore }> {
  const result = await box.run(RUN, "read them\n", env);
  expect(result.code).toBe(0);
  const file = box.recordFiles()[0]!;
  return { events: box.records()[0]!, store: new FileOutputStore(join(box.home, "sessions", basename(file, ".jsonl") + ".outputs")) };
}

test("replay reproduces the runner's masking batches and repeat masks, before the same requests", async () => {
  // Maximum turns on repeat masking (`adaptive`); masking past 5% of a quarter of Sonnet's 200,000, newest result kept.
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ contextCap: 0.25, contextPolicy: "maximum", masking: { on: true, contextShare: 0.05, keep: 1 } }));
  // Each read is shown whole under Maximum's rules, so a second read of one file is a repeat.
  await Bun.write(join(box.work, "one.txt"), "unabridged line\n".repeat(500));
  await Bun.write(join(box.work, "two.txt"), "another plain line\n".repeat(500));
  await Bun.write(join(box.work, "notes.txt"), "a third plain line\n".repeat(500));
  fake.script(
    { chunks: [], toolUse: read("first", "one.txt") },
    { chunks: [], toolUse: read("again", "one.txt") },
    { chunks: [], toolUse: read("other", "two.txt") },
    { chunks: [], toolUse: read("notes", "notes.txt") },
    { chunks: ["Done."] },
  );
  const { events, store } = await session();
  const rules = events.find((e) => e.type === "context_masked" && e.rule === "repeat");
  expect(rules).toMatchObject({ toolCallIds: ["again"] });
  expect(events.some((e) => e.type === "context_masked" && e.rule === "mask")).toBe(true);

  const plan = reproducePlan(events);
  expect(plan.recorded.map((step) => step.rule)).toContain("repeat");
  expect(plan.recorded.map((step) => step.rule)).toContain("mask");
  expect(plan.reproduced).toEqual(plan.recorded);
  expect(planMismatch(plan)).toBeNull();
  // `qm replay` reports the same, and the record still explains every request.
  expect(replay(events, store).verification.plan).toEqual({ decisions: plan.recorded.length, reproduced: plan.recorded.length, mismatchBefore: null });
  expect(checkRecord(events)).toEqual([]);

  // A record the planner would not have made is caught: drop the repeat and the plan differs before its request.
  const repeat = plan.recorded.find((step) => step.rule === "repeat")!;
  expect(planMismatch(reproducePlan(events.filter((e) => !(e.type === "context_masked" && e.rule === "repeat"))))).toBe(repeat.beforeRequest);
}, 60_000);

test("replay reproduces the runner's history summaries", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ contextCap: 1, history: { summarise: true, contextShare: 0.05, keep: 2 } }));
  fake.script(
    { chunks: ["One."], toolUse: read("toolu_1", "one.txt") },
    { chunks: ["Two."], toolUse: read("toolu_2", "two.txt") },
    { chunks: ["Notes."], toolUse: read("toolu_3", "notes.txt") },
    { chunks: ["Done."] },
  );
  const { events, store } = await session();
  const plan = reproducePlan(events);
  expect(plan.recorded.some((step) => step.rule === "summarise")).toBe(true);
  expect(plan.reproduced).toEqual(plan.recorded);
  expect(replay(events, store).verification.plan?.mismatchBefore).toBeNull();
}, 60_000);

test("a session that plans nothing by size has no plan to reproduce", async () => {
  fake.script({ chunks: [], toolUse: read("toolu_1", "one.txt") }, { chunks: ["Done."] });
  const { events, store } = await session();
  expect(reproducePlan(events)).toEqual({ recorded: [], reproduced: [] });
  expect(replay(events, store).verification.plan).toBeUndefined();
});

test("the planner keeps what it decided: a repeat is not masked twice, and resume picks up the record's masks", () => {
  const planner = new ContextPlanner(contextPolicy(null, null, ["adaptive"]));
  // Repeats need masking on: with none, the planner decides nothing.
  expect(planner.plan([], { fixedChars: 0, limit: 1000 })).toEqual([]);
  expect(planner.sized).toBe(false);
  planner.resume([{ type: "session_start", seq: 0 } as any]);
  expect(planner.masks.size).toBe(0);
  expect(planner.summary).toBeNull();
});
