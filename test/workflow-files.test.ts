import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { connect } from "../src/gateway.ts";
import { Session, WorkflowError } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents } from "../src/record.ts";
import { continueSession } from "../src/continue.ts";
import { exchange } from "../src/exchange.ts";
import { cliText } from "../src/cli-output.ts";
import { discoverWorkflows, parseWorkflow } from "../src/workflows/file.ts";
import { settleStage, stageMessage, workflowState, type WorkflowDefinition, type WorkflowState } from "../src/workflows/state.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

/**
 * Workflow files and stages (milestone thirteen, ticket 03): `.quartermaster/workflows/<name>.md` parsed
 * into stages; `/workflow <name>` records `workflow_started` and `workflow_stage` events (never messages);
 * a stage the model claims done with `stage_done` is judged by its checks (milestone nine) when the turn
 * ends, and the next stage starts once they pass. The pure parts first, then through the runner in-process
 * over the fake provider; every record passes the rebuild check (ADR-0013) in `afterEach`.
 */

const FEATURE = `---
description: Spec, build and review
---

Keep it small.

## spec
Write the spec in spec.md.

## build
checks: status, fine
skill: careful

Build what the spec says.

## review
checks: all
gate: approval

Review the change.
`;

// ------------------------------------------------------------ parsing (pure)

test("a workflow file parses into stages with instructions, checks, gates and skills", () => {
  const parsed = parseWorkflow(FEATURE, "feature", "/x/feature.md");
  if (typeof parsed === "string") throw new Error(parsed);
  expect(parsed.description).toBe("Spec, build and review");
  expect(parsed.preamble).toBe("Keep it small.");
  expect(parsed.stages).toEqual([
    { name: "spec", instructions: "Write the spec in spec.md.", checks: [], gate: false },
    { name: "build", instructions: "Build what the spec says.", checks: ["status", "fine"], gate: false, skill: "careful" },
    { name: "review", instructions: "Review the change.", checks: "all", gate: true },
  ]);
  expect(parsed.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
});

test.each([
  ["no stages", "Just text.", "it has no stages"],
  ["a stage with nothing", "## spec\n", 'its stage "spec" has no instructions'],
  ["two stages of one name", "## a\nx\n## a\ny", 'two stages named "a"'],
  ["a gate that is not one", "## a\ngate: maybe\n\nx", 'its stage "a" has a gate "maybe"'],
])("a workflow file with %s is refused", (_why, text, problem) => {
  expect(parseWorkflow(text, "w", "/w.md")).toContain(problem);
});

test("a workflow's name must be lowercase letters, digits and hyphens", () => {
  expect(parseWorkflow("## a\nx", "Bad_Name", "/b.md")).toContain("is not lowercase letters");
});

// ------------------------------------------------------------ transitions (pure)

const definition = (gate: boolean): WorkflowDefinition => ({
  name: "w",
  description: "",
  preamble: "",
  source: "/w.md",
  hash: "sha256:0",
  stages: [
    { name: "one", instructions: "Do one.", checks: ["t"], gate },
    { name: "two", instructions: "Do two.", checks: [], gate: false },
  ],
});
const claimed = (gate: boolean): WorkflowState => ({ definition: definition(gate), stage: 0, status: "claimed", finished: false });

test("a claimed stage whose checks fail goes back to work; passing, it is done and the next starts, or it waits at its gate", () => {
  expect(settleStage(claimed(false), [{ name: "t", outcome: "fail-new" }])).toEqual([
    { name: "w", stage: "one", index: 0, status: "checks_failed", checks: [{ name: "t", outcome: "fail-new" }] },
  ]);
  expect(settleStage(claimed(false), [{ name: "t", outcome: "pass" }]).map((e) => [e.stage, e.status, e.approval])).toEqual([
    ["one", "done", "none"],
    ["two", "started", undefined],
  ]);
  expect(settleStage(claimed(true), [{ name: "t", outcome: "fail-known" }])).toEqual([
    { name: "w", stage: "one", index: 0, status: "awaiting_approval", approval: "pending", checks: [{ name: "t", outcome: "fail-known" }] },
  ]);
  // A check the config does not have never passes.
  expect(settleStage(claimed(false), [{ name: "t", outcome: "unknown" }])[0]!.status).toBe("checks_failed");
});

test("the state is a function of the events; the last stage done finishes the workflow", () => {
  const def = definition(false);
  const at = (status: string, index: number) => ({ type: "workflow_stage", seq: 0, time: "", name: "w", stage: def.stages[index]!.name, index, status });
  const events = [{ type: "workflow_started", seq: 0, time: "", name: "w", definition: def }, at("started", 0), at("claimed", 0), at("done", 0), at("started", 1)] as any[];
  expect(workflowState(events)).toMatchObject({ stage: 1, status: "started", finished: false });
  expect(workflowState([...events, at("done", 1)])).toMatchObject({ finished: true });
  expect(workflowState([])).toBeUndefined();
});

test("a stage's message names the stage, its checks and its gate, the preamble and request going with the first", () => {
  const def = { ...definition(true), preamble: "Keep it small." };
  const first = stageMessage(def, 0, "make a widget");
  expect(first).toStartWith('Workflow "w", stage 1 of 2: one.\n\nKeep it small.\n\nDo one.');
  expect(first).toContain("call stage_done");
  expect(first).toContain("Quartermaster then runs its checks (t)");
  expect(first).toContain("only the developer can approve it");
  expect(first).toEndWith("User request: make a widget");
  expect(stageMessage(def, 1)).not.toContain("Keep it small.");
});

// ------------------------------------------------------------ through the runner

let fake: FakeProvider;
let root: string;
let work: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-workflow-files-"));
  work = join(root, "work");
  mkdirSync(join(work, ".quartermaster", "workflows"), { recursive: true });
  process.env.QM_HOME = join(root, "home");
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
});

afterEach(async () => {
  await fake.stop();
  for (const [key, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.base], ["QM_AGENTS_HOME", saved.agents]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    const dir = join(root, "home", "sessions");
    checkRecords(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)) : []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** `status` fails while `broken.txt` exists; `fine` always passes. */
const STATUS = { name: "status", command: "if (Test-Path broken.txt) { exit 1 } else { exit 0 }" };
const FINE = { name: "fine", command: "exit 0" };

function project(workflow = FEATURE) {
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: { baseline: false, list: [STATUS, FINE] } }));
  writeFileSync(join(work, ".quartermaster", "workflows", "feature.md"), workflow);
  const skill = join(work, ".quartermaster", "skills", "careful");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "---\nname: careful\ndescription: Work carefully.\n---\nRead before you write.");
}

async function session() {
  const events: RunnerEvent[] = [];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    permissionLevel: "yolo",
    onEvent: (event) => events.push(event),
    extensions: noExtensions(newSessionId()),
  });
  return { s, events, record: () => readEvents(s.record.path) };
}

/** The session's tool set (fixed at start, ADR-0006). */
const toolNames = (s: Session) => (s as unknown as { tools: { name: string }[] }).tools;
const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const done = (id: string, summary = "Did it.") => call(id, "stage_done", { summary });
const userTexts = (n: number) => (fake.requests[n]!.json.messages as any[]).filter((m) => m.role === "user").flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((p: any) => p.type === "text").map((p: any) => p.text)));
const stages = (events: any[]) => events.filter((e) => e.type === "workflow_stage").map((e) => `${e.stage}:${e.status}`);

test("/workflow runs a workflow's stages: each claimed done, judged by its checks, and the next sent by Quartermaster", async () => {
  project();
  writeFileSync(join(work, "broken.txt"), "x");
  fake.script(
    // spec: no checks, no gate: done at once, build due.
    done("s1"),
    { chunks: ["Spec written."] },
    // build: its checks fail (broken.txt), so it is not done.
    done("b1"),
    { chunks: ["Built."] },
    // the developer's next message: the model is told, fixes it, claims again.
    call("w1", "shell", { command: "Remove-Item broken.txt" }),
    done("b2"),
    { chunks: ["Fixed."] },
    // review (the gate) is asked in test/workflow-gates.test.ts.
  );
  const { s, events, record } = await session();
  expect(toolNames(s).map((t) => t.name)).toContain("stage_done");

  await s.startWorkflow("feature", "a widget");
  expect(s.workflowStageDue).toBe(true);
  // The first stage's message: Quartermaster's, with the preamble and the request; the command typed beside it.
  const firstMessage = record().find((e) => e.type === "user_message")!;
  expect(firstMessage).toMatchObject({ by: "quartermaster", notice: "workflow", workflow: { name: "feature", stage: "spec" }, typed: "/workflow feature a widget" });
  expect(userTexts(0).at(-1)).toContain("Keep it small.");
  expect(userTexts(0).at(-1)).toEndWith("User request: a widget");

  await s.runWorkflowStage();
  // The build stage's instructions start with its skill's body.
  expect(userTexts(2).at(-1)).toContain('stage 2 of 3: build.\n\nRead before you write.\n\nBuild what the spec says.');
  expect(s.workflowStageDue).toBe(false);
  expect(s.workflowNow).toMatchObject({ stage: 1, status: "checks_failed" });

  await s.turn("try again");
  // The model is told why its stage is not done, before the developer's message.
  // (The checks' own notice, milestone nine's, follows it.)
  const told4 = userTexts(4);
  expect(told4.at(-1)).toBe("try again");
  expect(told4.at(-3)).toBe(
    'Stage "build" of workflow "feature" is not done: its checks did not pass (status fail-new, fine pass). Fix them, then call stage_done again.',
  );
  expect(s.workflowNow).toMatchObject({ stage: 2, status: "started" });
  expect(s.workflowStageDue).toBe(true);
  s.end("user_exit");

  const recorded = record();
  expect(stages(recorded)).toEqual(["spec:started", "spec:claimed", "spec:done", "build:started", "build:claimed", "build:checks_failed", "build:claimed", "build:done", "review:started"]);
  // Recorded, never sent: the workflow's events are not messages.
  const started = recorded.find((e) => e.type === "workflow_started")!;
  expect((started.definition as any).stages[1]).toMatchObject({ name: "build", skill: "careful", skillBody: "Read before you write." });
  expect((started.definition as any).hash).toMatch(/^sha256:/);
  expect(recorded.find((e) => e.status === "claimed")!.summary).toBe("Did it.");
  // The build stage's checks ran when its claims' turns ended, recorded as milestone nine records them.
  expect(recorded.filter((e) => e.type === "check_run").map((e) => [e.name, e.exitCode])).toEqual([["status", 1], ["fine", 0], ["status", 0], ["fine", 0]]);
  // Told to clients as the record has them; the command line says each in a line.
  const told = events.filter((e) => e.type === "workflow_stage");
  expect(told).toHaveLength(9);
  expect(cliText(told[5]!).err).toBe('qm: workflow "feature": stage "build": its checks did not pass (status fail-new, fine pass); not done.\n');
  // The Exchange shows each as a quiet line, and the stage's message as Quartermaster's.
  const items = exchange(recorded);
  expect(items.filter((i) => i.kind === "workflow")).toHaveLength(9);
  expect(items.find((i) => i.kind === "user")).toMatchObject({ source: "quartermaster", label: "Quartermaster (workflow feature, stage spec)" });
}, 60_000);

test("workflow skills follow explicit refresh rather than mid-session config edits", async () => {
  project();
  const { s } = await session();
  try {
    writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ skills: { off: ["careful"] } }));
    fake.script({ chunks: ["Spec."] });
    await s.startWorkflow("feature");
    s.stopWorkflow();
    s.refreshSkills();
    expect(() => s.startWorkflow("feature")).toThrow('names the skill "careful", which is not found');
  } finally { s.end("user_exit"); }
});

test("/workflow refuses a missing workflow, a second one while one runs, and a stage_done with no workflow", async () => {
  project();
  fake.script(done("x1"), { chunks: ["Ok."] });
  const { s, record } = await session();
  expect(() => s.startWorkflow("nope")).toThrow(new WorkflowError('no workflow "nope" in .quartermaster/workflows: there are feature'));
  // The model calling stage_done with no workflow running is told so.
  await s.turn("say done");
  const result = record().find((e) => e.type === "tool_result")!;
  expect((result.message as any).isError).toBe(true);
  expect(JSON.stringify((result.message as any).content)).toContain("No workflow is running");
  fake.script({ chunks: ["Spec."] });
  await s.startWorkflow("feature");
  expect(() => s.startWorkflow("feature")).toThrow('the workflow "feature" is running (stage "spec"); stop it first with /workflow stop');
  s.stopWorkflow();
  expect(s.workflowNow).toMatchObject({ finished: true, status: "stopped" });
  s.end("user_exit");
});

test("a folder without workflows gets no stage_done; a continued session keeps its workflow and its tool", async () => {
  const bare = await session();
  expect(toolNames(bare.s).map((t) => t.name)).not.toContain("stage_done");
  bare.s.end("user_exit");

  project();
  fake.script({ chunks: ["Spec."] });
  const { s } = await session();
  await s.startWorkflow("feature");
  s.end("user_exit");
  const again = await continueSession(s.record.sessionId, { onEvent: () => {} });
  expect(toolNames(again).map((t) => t.name)).toContain("stage_done");
  expect(again.workflowNow).toMatchObject({ stage: 0, status: "started" });
  again.end("user_exit");
});

test("discoverWorkflows skips a file that is not valid, saying why", () => {
  project();
  writeFileSync(join(work, ".quartermaster", "workflows", "broken.md"), "no stages here");
  const found = discoverWorkflows(work);
  expect(found.workflows.map((w) => w.name)).toEqual(["feature"]);
  expect(found.notices[0]).toContain("broken.md is skipped: it has no stages");
});
