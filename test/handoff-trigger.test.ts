import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import type { SessionEvent } from "../src/record.ts";

/**
 * The automatic trigger (ticket 03): after a turn whose context share is at
 * or past `handoff.contextShare`, `qm run` drafts a Handoff before reading
 * the next message, as `/handoff` does.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 has a 200,000-token context limit in prices/anthropic.json.
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "allow-edits"];
const HANDOFF = "## Goal\nRename the widget.\n\n## Next steps\nRename it.";
const TRIGGERED = "drafting a Handoff";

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

const writeConfig = (config: unknown) => {
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify(config));
};
const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];
const isDrafting = (request: { json: unknown }) => JSON.stringify(request.json).includes("Write a Handoff");

test("at the default share, 50% of the capped window (90% of the limit), the Handoff is drafted after the turn that reaches it, and not before", async () => {
  // Pinned: the default auto-continue would start a new session; this test is about the share alone.
  writeConfig({ handoff: { autoContinue: false } });
  fake.script(
    // The cap is 180,000 of the 200,000 limit. 61,000 is 33.9% of it: under.
    { chunks: ["A."], usage: { input: 60_000, output: 1000 } },
    // 90,000 is 50.0% of the cap: at the share.
    { chunks: ["B."], usage: { input: 9000, output: 1000, cacheRead: 80_000 } },
    { chunks: [HANDOFF] },
  );

  // The Handoff comes before any further message is read: "q" answers [s]tart · [e]dit · [q]uit.
  const result = await box.run(RUN, "one\ntwo\nq\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(3);
  expect(isDrafting(fake.requests[1]!)).toBe(false);
  expect(isDrafting(fake.requests[2]!)).toBe(true);
  expect(result.stderr).toContain(
    "qm: turn 2 context is 90,000 of 200,000 tokens (45.0%; 50.0% of the 180,000-token cap), at or past handoff.contextShare of 50%: drafting a Handoff.\n",
  );
  // Said once, after turn 2's usage lines.
  expect(result.stderr.split(TRIGGERED)).toHaveLength(2);
  expect(result.stderr.indexOf(TRIGGERED)).toBeGreaterThan(result.stderr.indexOf("turn 2 cost"));
  expect(result.stdout).toContain(`--- Handoff ---\n${HANDOFF}\n---`);

  const events = box.records()[0]!;
  const users = ofType(events, "user_message");
  expect(users).toHaveLength(3);
  expect(users[2]).toMatchObject({ writtenBy: "quartermaster", purpose: "handoff" });
  expect(ofType(events, "handoff")).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: "session_end", reason: "handoff" });
});

test("the defaults: with no config, a session hands off at 50% of the capped window and carries on in a new session at once, 1 of 10", async () => {
  fake.script(
    // 92,000 is 51.1% of the 180,000-token cap: past the default share.
    { chunks: ["A."], usage: { input: 91_000, output: 1000 } },
    { chunks: [HANDOFF] },
    // The new session's first turn, the Handoff alone, under the share.
    { chunks: ["Carrying on."], usage: { input: 1000, output: 100 } },
  );

  // Only "one" is typed: the new session starts without a question.
  const result = await box.run(RUN, "one\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(3);
  expect(isDrafting(fake.requests[1]!)).toBe(true);
  expect(JSON.stringify(fake.requests[2]!.json)).toContain("Rename the widget.");
  expect(result.stderr).toContain("at or past handoff.contextShare of 50%: drafting a Handoff.");
  expect(result.stderr).toContain("qm: auto-continue: starting a new session from the Handoff (1 of 10 in a row).");
  expect(box.records()).toHaveLength(2);
  const started = box.records().find((events) => events[1]?.type === "started_from")!;
  expect(started[1]).toMatchObject({ type: "started_from", autoContinueCount: 1 });
  expect(started[0]).toMatchObject({ settings: { handoff: { contextShare: 0.5, autoContinue: true, autoContinueLimit: 10 } } });
});

test("a share exactly at the setting triggers the Handoff", async () => {
  // No cap, so the share is of the model's limit.
  writeConfig({ contextCap: 1, handoff: { contextShare: 0.5, autoContinue: false } });
  // 100,000 of 200,000 is 50.0%.
  fake.script({ chunks: ["A."], usage: { input: 99_000, output: 1000 } }, { chunks: [HANDOFF] });

  const result = await box.run(RUN, "one\nq\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(2);
  expect(isDrafting(fake.requests[1]!)).toBe(true);
  expect(result.stderr).toContain("(50.0%), at or past handoff.contextShare of 50%: drafting a Handoff.");
});

test("the check waits for the turn to end: a request inside the turn past the share does not trigger it", async () => {
  writeConfig({ handoff: { autoContinue: false } });
  writeFileSync(join(box.work, "widget.ts"), "export const widget = 1;\n");
  fake.script(
    // The turn's first request is already past the default 40% (85%), but the turn goes on with a tool call.
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "widget.ts" } }, usage: { input: 170_000, output: 100 } },
    { chunks: ["Read it."], usage: { input: 1000, output: 100, cacheRead: 170_000 } },
    { chunks: [HANDOFF] },
  );

  const result = await box.run(RUN, "read the widget\nq\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(3);
  // The second request carries the tool result: the turn was not cut off.
  expect(isDrafting(fake.requests[1]!)).toBe(false);
  expect(JSON.stringify(fake.requests[1]!.json)).toContain("export const widget");
  expect(isDrafting(fake.requests[2]!)).toBe(true);
  const events = box.records()[0]!;
  expect(ofType(events, "tool_result")).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: "session_end", reason: "handoff" });
});

test("the context warning keeps its own share: warned at 70%, handed off at 85%", async () => {
  writeConfig({ contextCap: 1, warnings: { contextShare: 0.7 }, handoff: { contextShare: 0.85, autoContinue: false } });
  fake.script(
    // 151,000 is 75.5%: warned, not handed off.
    { chunks: ["A."], usage: { input: 150_000, output: 1000 } },
    // 172,000 is 86.0%: both.
    { chunks: ["B."], usage: { input: 20_000, output: 1000, cacheRead: 151_000 } },
    { chunks: [HANDOFF] },
  );

  const result = await box.run(RUN, "one\ntwo\nq\n", env);

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("warning: turn 1 context is 151,000 of 200,000 tokens (75.5%), past the 70% threshold. Time to wrap up this session.");
  // On the turn that fires the trigger, the warning says what happens next rather than asking to wrap up.
  expect(result.stderr).toContain("warning: turn 2 context is 172,000 of 200,000 tokens (86.0%), past the 70% threshold. A Handoff is drafted next.");
  // The drafting turn, which ends the session, is not warned about the context it filled.
  expect(result.stderr).not.toContain("warning: turn 3 context");
  const warned = box.records()[0]!.filter((e: any) => e.type === "warning" && e.kind === "context_share").map((e: any) => e.turn);
  expect(warned).toEqual([1, 2]);
  expect(result.stderr).toContain("qm: turn 2 context is 172,000 of 200,000 tokens (86.0%), at or past handoff.contextShare of 85%: drafting a Handoff.");
  expect(result.stderr.split(TRIGGERED)).toHaveLength(2);
  expect(fake.requests).toHaveLength(3);
  expect(isDrafting(fake.requests[2]!)).toBe(true);
});

test("null turns the automatic trigger off", async () => {
  writeConfig({ handoff: { contextShare: null } });
  fake.script({ chunks: ["A."], usage: { input: 190_000, output: 1000 } }, { chunks: ["B."] });

  const result = await box.run(RUN, "one\ntwo\n", env);

  expect(result.code).toBe(0);
  expect(result.stderr).not.toContain(TRIGGERED);
  expect(fake.requests).toHaveLength(2);
  expect(fake.requests.some(isDrafting)).toBe(false);
  expect(ofType(box.records()[0]!, "session_end")).toEqual([expect.objectContaining({ reason: "user_exit" })]);
});

test("a drafting turn that fails leaves the session open, and the trigger waits for the next turn", async () => {
  // The drafting request after turn 1 is not scripted, so the fake rejects it.
  fake.script({ chunks: ["A."], usage: { input: 190_000, output: 1000 } });

  const result = await box.run(RUN, "one\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(2);
  expect(result.stderr.split(TRIGGERED)).toHaveLength(2);
  expect(result.stderr).toContain("no Handoff was drafted");
  const events = box.records()[0]!;
  expect(ofType(events, "handoff")).toHaveLength(0);
  expect(ofType(events, "session_end")).toEqual([expect.objectContaining({ reason: "user_exit" })]);
});

for (const [setting, why] of [
  [{ handoff: { contextShare: 80 } }, "a share over 1"],
  [{ handoff: { contextShare: 0 } }, "a share of 0, refused as warnings.contextShare is"],
  [{ handoff: { contextShare: "0.8" } }, "a share that is a string"],
  [{ handoff: 0.8 }, "a handoff that is not an object"],
] as const) {
  test(`an invalid setting is refused before the session starts, naming the file: ${why}`, async () => {
    writeConfig(setting);

    const result = await box.run(RUN, "one\n", env);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(join(box.home, "config.json"));
    expect(result.stderr).toContain(`"handoff`);
    expect(fake.requests).toHaveLength(0);
    expect(box.records()).toHaveLength(0);
  });
}

test("with no known context limit, session start says once that only /handoff will work, and the trigger never fires", async () => {
  fake.script(
    { chunks: ["A."], usage: { input: 900_000, output: 1000 } },
    { chunks: ["B."], usage: { input: 900_000, output: 1000 } },
  );

  const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-not-in-the-table"], "one\ntwo\n", env);

  expect(result.code).toBe(0);
  const notice = "qm: the context limit of claude-not-in-the-table is unknown, so the automatic Handoff is off; /handoff still works.\n";
  expect(result.stderr).toContain(notice);
  expect(result.stderr.split(notice)).toHaveLength(2);
  // Said at start, before the first turn's usage.
  expect(result.stderr.indexOf(notice)).toBeLessThan(result.stderr.indexOf("turn 1 tokens"));
  expect(result.stderr).not.toContain(TRIGGERED);
  expect(fake.requests).toHaveLength(2);
});

test("with no known context limit and the trigger off, nothing is said about it", async () => {
  writeConfig({ handoff: { contextShare: null } });
  fake.script({ chunks: ["A."] });

  const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-not-in-the-table"], "one\n", env);

  expect(result.code).toBe(0);
  expect(result.stderr).not.toContain("automatic Handoff");
});
