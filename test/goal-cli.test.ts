import { afterEach, beforeEach, expect, test } from "bun:test";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";
import { recoverRun } from "../src/studio.ts";

/** `qm run --goal`: the Plan Run engine the app uses, run from the terminal before the prompt. */

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-local-test-key\n");
  env = { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" };
});
afterEach(async () => {
  await fake.stop();
  box.cleanup();
});

test("qm run --goal works a round, has it reviewed and records the run as the app does", async () => {
  fake.script({ chunks: ["Wrote the fixture."] }, { chunks: [JSON.stringify({ verdict: "met", evidence: ["The fixture is in place"] })] });
  const { code, stderr } = await box.run([...SONNET, "--goal", "Write the fixture", "--goal-tokens", "5000"], "", env);
  expect(code).toBe(0);
  expect(stderr).toContain("qm: goal: Running · Working · round 1");
  expect(stderr).toContain("qm: goal: Running · Reviewing evidence");
  expect(stderr).toContain("qm: goal complete after 2 requests");
  expect(fake.requests).toHaveLength(2);
  const [events] = box.records();
  const run = recoverRun(events!);
  expect(run).toMatchObject({ status: "complete", used: 2, plan: { kind: "goal", request: "Write the fixture", tokenLimit: 5000 } });
  expect(run!.evidence).toEqual(["The fixture is in place"]);
  // The objective is sent as Quartermaster's own message, as the app's goal sends it.
  expect(events!.some((event) => event.type === "user_message" && event.by === "quartermaster")).toBe(true);
});

test("qm run --goal stops at its token budget", async () => {
  fake.script({ chunks: ["Partial work"] });
  const { code, stderr } = await box.run([...SONNET, "--goal", "Write the fixture", "--goal-tokens", "5"], "", env);
  expect(code).toBe(0);
  expect(stderr).toContain("Token budget reached");
  expect(fake.requests).toHaveLength(1);
});

test("qm run refuses a goal budget that is not a whole number, and one without a goal", async () => {
  expect((await box.run([...SONNET, "--goal", "x", "--goal-tokens", "1.5"], "", env)).stderr).toContain("--goal-tokens takes a whole number");
  expect((await box.run([...SONNET, "--goal-tokens", "100"], "", env)).stderr).toContain("--goal-tokens sets the budget of a --goal");
  expect(fake.requests).toHaveLength(0);
});
