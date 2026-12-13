import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { connect } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { loadExtensions } from "../src/extensions.ts";
import { loadSettings } from "../src/settings.ts";
import { newSessionId, readEvents } from "../src/record.ts";
import { requestHandoff, startFromHandoff } from "../src/handoff.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * Workflows across Handoffs (milestone thirteen, ticket 05), the milestone's done-when: a feature
 * workflow hands off mid-stage with an approval pending; the session started from the Handoff shows the
 * same pending approval, in its record, its Handoff text and its task list, and cannot pass it without
 * the developer. In-process for the first session, then both clients' starts from its Handoff. The
 * sandbox's cleanup runs the hash and rebuild checks on every record.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const FEATURE = `---
description: Spec, build and review
---

## spec
gate: approval

Write the spec in spec.md.

## build
checks: fine

Build what the spec says.

## review
gate: approval

Review the change.
`;
const HANDOFF = "## Goal\nBuild the widget.\n\n## Next steps\nWait for the spec's approval, then build.";
/** Answers to the four start questions that keep every default. */
const DEFAULTS = "\n\n\n\n";

let fake: FakeProvider;
let box: Sandbox;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  mkdirSync(join(box.work, ".quartermaster", "workflows"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "workflows", "feature.md"), FEATURE);
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ checks: { baseline: false, list: [{ name: "fine", command: "exit 0" }] } }));
  process.env.QM_HOME = box.home;
  process.env.QM_AGENTS_HOME = box.agents;
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: KEY });
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  for (const [key, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.base], ["QM_AGENTS_HOME", saved.agents]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  box.cleanup();
});

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const ofType = (events: any[], type: string) => events.filter((e) => e.type === type);
const userTexts = (n: number) =>
  (fake.requests[n]!.json.messages as any[]).filter((m) => m.role === "user").flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((p: any) => p.type === "text").map((p: any) => p.text)));

/** A session that started the feature workflow, claimed its spec stage, and handed off with the gate pending. */
async function handedOff() {
  fake.script(call("s1", "stage_done", { summary: "Spec written." }), { chunks: ["The spec is written."] }, { chunks: [HANDOFF] });
  const cwd = box.work;
  const settings = loadSettings(cwd);
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd,
    settings,
    permissionLevel: "yolo",
    onEvent: () => {},
    extensions: await loadExtensions({ cwd, settings, model: "claude-sonnet-4-5", sessionId: newSessionId() }),
  });
  await s.startWorkflow("feature", "a widget");
  expect(s.pendingGate).toMatchObject({ name: "feature", stage: "spec" });
  const request = await requestHandoff(s);
  if (!request.ok) throw new Error(`no Handoff: ${request.reason}`);
  return { first: s, handoff: request.handoff };
}

test("done-when: a workflow handed off with its approval pending resumes in the new session, which cannot pass the gate without the developer", async () => {
  const { first, handoff } = await handedOff();
  // The Handoff carries the state: in its text, a Workflow section; in its record, the state itself.
  expect(handoff.text).toStartWith(HANDOFF);
  expect(handoff.text).toContain(
    ["## Workflow", `Workflow "feature" (${join(box.work, ".quartermaster", "workflows", "feature.md")}), stage 1 of 3:`, "- spec: done, waiting for the developer's approval (gate)", "- build: pending", "- review: pending"].join("\n"),
  );
  expect(handoff.workflow).toMatchObject({ stage: 0, status: "awaiting_approval", definition: { name: "feature" } });

  // The new session, started from the Handoff: the model tries to pass the gate, and is refused.
  fake.script(call("n1", "stage_done", { summary: "Approved, moving on." }), { chunks: ["I cannot approve it; waiting for you."] });
  const { session, firstTurn } = await startFromHandoff(handoff, { onEvent: () => {}, permissionLevel: "yolo" });
  await firstTurn;
  expect(session.pendingGate).toEqual({ name: "feature", stage: "spec", index: 0, of: 3, next: "build" });
  expect(session.workflowStageDue).toBe(false);
  const events = readEvents(session.record.path) as any[];
  expect(ofType(events, "started_from")[0].workflow).toEqual(handoff.workflow);
  const refused = ofType(events, "tool_result").find((e) => e.message.toolCallId === "n1");
  expect(refused.message.isError).toBe(true);
  expect(refused.message.content[0].text).toContain("Only the developer can approve it");
  expect(ofType(events, "workflow_gate")).toHaveLength(0);

  // The task list carries it too: the stages lead the carried list, the gate said.
  const sent = userTexts(3);
  const carried = sent.find((text) => text.startsWith("Open tasks carried over"))!;
  expect(carried).toContain("[in progress] Workflow feature: spec (waiting for the developer's approval)\n[pending] Workflow feature: build\n[pending] Workflow feature: review");
  expect(sent).toContain(handoff.text);

  // The developer's answer, and only it, passes the gate: the build stage starts.
  fake.script({ chunks: ["Building."] });
  session.answerGate("spec", "approved", "app");
  expect(session.workflowStageDue).toBe(true);
  await session.runWorkflowStage();
  expect(userTexts(5).at(-1)).toStartWith('Workflow "feature", stage 2 of 3: build.');
  session.end("user_exit");
  const after = readEvents(session.record.path) as any[];
  expect(ofType(after, "workflow_gate")[0]).toMatchObject({ stage: "spec", decision: "approved", by: "developer", via: "app" });
  expect(ofType(after, "workflow_stage").map((e) => `${e.stage}:${e.status}`)).toEqual(["spec:done", "build:started"]);
  expect(first.ended).toBe(true);
}, 60_000);

test("a handoff preserves pending stage instructions exactly once, even across a second handoff", async () => {
  const { handoff } = await handedOff();
  fake.script({chunks: ["Waiting."]}, {chunks: [HANDOFF]}, {chunks: ["Continuing."]},
    {chunks: ["Building."]}, {chunks: [HANDOFF]}, {chunks: ["Already building."]});
  const a = await startFromHandoff(handoff, { onEvent: () => {}, permissionLevel: "yolo" });
  await a.firstTurn;
  a.session.answerGate("spec", "approved", "app");
  const pending = await requestHandoff(a.session);
  if (!pending.ok) throw Error(pending.reason);
  expect(pending.handoff.workflow?.instructionsPending).toBe(true);
  const b = await startFromHandoff(pending.handoff, { onEvent: () => {}, permissionLevel: "yolo" });
  await b.firstTurn;
  expect(b.session.workflowStageDue).toBe(true);
  await b.session.runWorkflowStage();
  expect(userTexts(fake.requests.length - 1).at(-1)).toContain("Build what the spec says.");
  expect(b.session.workflowStageDue).toBe(false);
  const delivered = await requestHandoff(b.session);
  if (!delivered.ok) throw Error(delivered.reason);
  expect(delivered.handoff.workflow?.instructionsPending).toBeUndefined();
  const c = await startFromHandoff(delivered.handoff, { onEvent: () => {}, permissionLevel: "yolo" });
  await c.firstTurn;
  expect(c.session.workflowStageDue).toBe(false);
  c.session.end("user_exit");
});

test("qm run --from asks the carried gate before the first prompt; rejected, the stage is open again", async () => {
  const { handoff } = await handedOff();
  fake.script({ chunks: ["Picking up the spec."] }, { chunks: ["Shortening it."] });
  const result = await box.run(["run", "--from", handoff.sessionId], `s\n${DEFAULTS}r\nmake it shorter\n`, { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('Workflow "feature": stage "spec" (1 of 3) is done and waits for your approval. Approving starts stage "build".\nApprove? [a]pprove');
  const records = box.records();
  const started = records.find((events) => events.some((e) => e.type === "started_from"))!;
  expect(ofType(started, "workflow_gate")[0]).toMatchObject({ decision: "rejected", by: "developer", via: "cli" });
  expect(ofType(started, "workflow_stage").at(-1)).toMatchObject({ stage: "spec", status: "started", reopened: true });
  // The model hears the rejection before the developer's message (the task list's reminder, for the carried stages, too).
  const sent = userTexts(4);
  expect(sent.at(-1)).toBe("make it shorter");
  expect(sent).toContain(
    'The developer did not approve stage "spec" of workflow "feature": it is open again. Do what they ask, then call stage_done again.',
  );
}, 60_000);
