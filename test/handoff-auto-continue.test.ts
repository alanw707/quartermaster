import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import type { SessionEvent } from "../src/record.ts";

/**
 * Auto-continue (ticket 06): with `handoff.autoContinue` on, an automatic
 * Handoff starts its new session at once, on the old session's settings,
 * until `handoff.autoContinueLimit` automatic Handoffs in a row; a message
 * the developer types counts them afresh.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
// claude-sonnet-4-5 has a 200,000-token context limit in prices/anthropic.json.
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "allow-edits"];
const handoffText = (n: number) => `## Goal\nRename the widget.\n\n## Next steps\nStep ${n}.`;
// 150,000 of 200,000 is 75%: past a contextShare of 0.5.
const PAST = { input: 150_000, output: 1000 };
const UNDER = { input: 1000, output: 100 };
const START_CHOICE = "[s]tart · [e]dit · [q]uit";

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

const writeConfig = (config: unknown) => writeFileSync(join(box.home, "config.json"), JSON.stringify(config));
const ofType = (events: SessionEvent[], type: string) => events.filter((e) => e.type === type) as any[];
const isDrafting = (request: { json: unknown }) => JSON.stringify(request.json).includes("Write a Handoff");

/** The records in chain order, oldest first, followed through `started_from`. */
function chain(): SessionEvent[][] {
  const records = box.records();
  const startedFrom = (events: SessionEvent[]) => events.find((e) => e.type === "started_from")?.sessionId;
  const ordered = [records.find((events) => startedFrom(events) === undefined)!];
  for (let next; (next = records.find((events) => startedFrom(events) === ordered.at(-1)![0]!.sessionId)); ) ordered.push(next);
  expect(ordered).toHaveLength(records.length);
  return ordered;
}

test("a chain of automatic Handoffs starts each new session at once, and stops at the limit, saying why", async () => {
  writeConfig({ handoff: { contextShare: 0.5, autoContinue: true, autoContinueLimit: 2 } });
  fake.script(
    { chunks: ["A."], usage: PAST },
    { chunks: [handoffText(1)] },
    // The second session's first turn, the Handoff alone, also ends past the share.
    { chunks: ["B."], usage: PAST },
    { chunks: [handoffText(2)] },
    { chunks: ["C."], usage: PAST },
    { chunks: [handoffText(3)] },
  );

  // Only "one" and the "q" for the third Handoff are typed: the first two start without a question.
  const result = await box.run(RUN, "one\nq\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(6);
  expect(fake.requests.map(isDrafting)).toEqual([false, true, false, true, false, true]);
  // Each new session's first request is the Handoff alone.
  expect(JSON.stringify(fake.requests[2]!.json)).toContain("Step 1.");
  expect(JSON.stringify(fake.requests[4]!.json)).toContain("Step 2.");

  const [first, second, third] = chain();
  expect(chain()).toHaveLength(3);
  for (const record of [second!, third!]) {
    expect(record[0]).toMatchObject({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" });
  }
  expect(second![1]).toMatchObject({ type: "started_from", sessionId: first![0]!.sessionId, autoContinueCount: 1 });
  expect(third![1]).toMatchObject({ type: "started_from", sessionId: second![0]!.sessionId, autoContinueCount: 2 });
  expect(ofType(third!, "handoff")).toHaveLength(1);

  // The developer saw each Handoff, and was asked only about the third.
  for (const n of [1, 2, 3]) expect(result.stdout).toContain(`--- Handoff ---\n${handoffText(n)}\n---`);
  expect(result.stdout.split(START_CHOICE)).toHaveLength(2);
  expect(result.stderr).toContain("qm: auto-continue: starting a new session from the Handoff (1 of 2 in a row).");
  expect(result.stderr).toContain("qm: auto-continue: starting a new session from the Handoff (2 of 2 in a row).");
  expect(result.stderr).toContain(
    "qm: auto-continue stopped after 2 automatic Handoffs in a row, the limit set by handoff.autoContinueLimit; the Handoff waits for you.",
  );
});

test("a message the developer types counts automatic Handoffs afresh", async () => {
  writeConfig({ handoff: { contextShare: 0.5, autoContinue: true, autoContinueLimit: 1 } });
  fake.script(
    { chunks: ["A."], usage: PAST },
    { chunks: [handoffText(1)] },
    // The second session's first turn ends under the share; the developer then types "two".
    { chunks: ["B."], usage: UNDER },
    { chunks: ["C."], usage: PAST },
    { chunks: [handoffText(2)] },
    { chunks: ["D."], usage: UNDER },
  );

  const result = await box.run(RUN, "one\ntwo\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(6);
  // At a limit of 1, the second automatic Handoff starts only because "two" was typed in between.
  expect(result.stdout).not.toContain(START_CHOICE);
  const [, second, third] = chain();
  expect(second![1]).toMatchObject({ type: "started_from", autoContinueCount: 1 });
  expect(third![1]).toMatchObject({ type: "started_from", sessionId: second![0]!.sessionId, autoContinueCount: 1 });
  expect(result.stderr.split("(1 of 1 in a row)")).toHaveLength(3);
  expect(result.stderr).not.toContain("auto-continue stopped");
});

test("without a typed message, the limit counts across sessions: the second automatic Handoff waits at a limit of 1", async () => {
  writeConfig({ handoff: { contextShare: 0.5, autoContinue: true, autoContinueLimit: 1 } });
  fake.script(
    { chunks: ["A."], usage: PAST },
    { chunks: [handoffText(1)] },
    { chunks: ["B."], usage: PAST },
    { chunks: [handoffText(2)] },
  );

  const result = await box.run(RUN, "one\nq\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(4);
  expect(chain()).toHaveLength(2);
  expect(result.stdout.split(START_CHOICE)).toHaveLength(2);
  expect(result.stderr).toContain("qm: auto-continue stopped after 1 automatic Handoff in a row,");
});

test("/handoff always waits for the developer, with auto-continue on", async () => {
  writeConfig({ handoff: { contextShare: 0.5, autoContinue: true } });
  fake.script({ chunks: ["A."], usage: UNDER }, { chunks: [handoffText(1)] });

  const result = await box.run(RUN, "one\n/handoff\nq\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(2);
  expect(box.records()).toHaveLength(1);
  expect(result.stdout).toContain(START_CHOICE);
  expect(result.stderr).not.toContain("auto-continue");
});

test("with handoff.autoContinue off, an automatic Handoff waits, and nothing is said about it", async () => {
  // Auto-continue is on by default since milestone five (ticket 10); turned off, it says nothing.
  writeConfig({ handoff: { autoContinue: false } });
  fake.script({ chunks: ["A."], usage: { input: 190_000, output: 1000 } }, { chunks: [handoffText(1)] });

  const result = await box.run(RUN, "one\nq\n", env);

  expect(result.code).toBe(0);
  expect(box.records()).toHaveLength(1);
  expect(result.stdout).toContain(START_CHOICE);
  expect(result.stderr).not.toContain("auto-continue");
});

test("an auto-continued session still asks permission, at the old session's level", async () => {
  writeConfig({ handoff: { contextShare: 0.5, autoContinue: true } });
  fake.script(
    { chunks: ["A."], usage: PAST },
    { chunks: [handoffText(1)] },
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "widget.ts", content: "export const gadget = 1;\n" } }, usage: UNDER },
    { chunks: ["Written."], usage: UNDER },
  );

  // "y" answers the permission prompt in the second session; nothing else is asked.
  const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], "one\ny\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Allow? [y]es · [n]o · [a]lways ");
  const [, second] = chain();
  expect(second![0]).toMatchObject({ permissionLevel: "ask" });
  expect(ofType(second!, "permission")).toEqual([expect.objectContaining({ name: "write", decision: "allowed", by: "user" })]);
  expect(ofType(second!, "tool_result")).toHaveLength(1);
});

test("a Handoff that auto-continued cannot be started again", async () => {
  writeConfig({ handoff: { contextShare: 0.5, autoContinue: true } });
  fake.script({ chunks: ["A."], usage: PAST }, { chunks: [handoffText(1)] }, { chunks: ["B."], usage: UNDER });
  await box.run(RUN, "one\n", env);
  const [first, second] = chain();

  const again = await box.run(["run", "--from", first![0]!.sessionId as string], "s\n", env);

  expect(again.code).not.toBe(0);
  expect(again.stderr).toContain(`the Handoff of session ${first![0]!.sessionId} has already started session ${second![0]!.sessionId}`);
  expect(box.records()).toHaveLength(2);
});

for (const [setting, why] of [
  [{ handoff: { autoContinue: "yes" } }, "autoContinue that is not true or false"],
  [{ handoff: { autoContinueLimit: 0 } }, "a limit of 0"],
  [{ handoff: { autoContinueLimit: 1.5 } }, "a limit that is not whole"],
  [{ handoff: { autoContinueLimit: "3" } }, "a limit that is a string"],
] as const) {
  test(`an invalid auto-continue setting is refused before the session starts, naming the file: ${why}`, async () => {
    writeConfig(setting);

    const result = await box.run(RUN, "one\n", env);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(join(box.home, "config.json"));
    expect(result.stderr).toContain(`"handoff.autoContinue`);
    expect(fake.requests).toHaveLength(0);
    expect(box.records()).toHaveLength(0);
  });
}
