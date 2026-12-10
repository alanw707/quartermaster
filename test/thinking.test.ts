/**
 * Thinking (ADR-0017): a model that can reason is asked to, at `thinking`
 * (medium by default); its thinking streams, is timed, and shows as an
 * exchange item before its reply. `off` sends none.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exchange } from "../src/exchange.ts";
import { checkRecord } from "../src/rebuild-check.ts";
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
  fake.release();
  await fake.stop();
  box.cleanup();
});

test("a new session asks a model that can reason to think, and records and shows the thinking before the reply", async () => {
  fake.script({ thinking: ["The widget is ", "in widget.ts."], chunks: ["Renamed."] });
  const result = await box.run(RUN, "rename the widget\n", env);
  expect(result.code).toBe(0);

  expect(fake.requests[0]!.json.thinking).toBeDefined();
  // stdout is the exchange; how long it thought goes to stderr.
  expect(result.stdout).not.toContain("The widget is");
  expect(result.stderr).toMatch(/\(thought for \d+s\)/);

  const events = box.records()[0]!;
  const reply = events.find((e) => e.type === "assistant_message") as any;
  expect(reply.thinkingMs).toBeGreaterThanOrEqual(0);
  const items = exchange(events).filter((item) => item.kind === "thinking" || item.kind === "reply");
  expect(items.map((item) => item.kind)).toEqual(["thinking", "reply"]);
  expect(items[0]).toMatchObject({ kind: "thinking", text: "The widget is in widget.ts." });
  // Never sent back as anything but what it was: the record still rebuilds request by request.
  expect(checkRecord(events)).toEqual([]);
});

test("thinking sent without a summary shows as an item with no text", async () => {
  fake.script({ thinking: [""], chunks: ["Done."] });
  await box.run(RUN, "go\n", env);
  expect(exchange(box.records()[0]!).find((item) => item.kind === "thinking")).toMatchObject({ text: "" });
});

test("thinking off asks for none: Pi says so outright to a model that can reason", async () => {
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ thinking: "off" }));
  fake.script({ chunks: ["Hi."] });
  await box.run(RUN, "hello\n", env);
  expect(fake.requests[0]!.json.thinking).toEqual({ type: "disabled" });
  expect((box.records()[0]!.find((e) => e.type === "session_start") as any).settings.thinking).toBe("off");
});
