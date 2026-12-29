import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { continueSession } from "../src/continue.ts";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { loadExtensions, noExtensions } from "../src/extensions.ts";
import { connect } from "../src/gateway.ts";
import { BUILTIN_PROMPTS, normalizeText } from "../src/prompts.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { sha256 } from "../src/requests.ts";
import { Session } from "../src/runner.ts";
import { loadSettings } from "../src/settings.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// Chief and workers (milestone ten, tickets 01 and 02; ADR-0023): `delegate` runs each job as a worker session in-process.

let fake: FakeProvider;
let root: string;
let work: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };
const sessionsDir = () => join(root, "home", "sessions");
const recordFiles = () => (existsSync(sessionsDir()) ? readdirSync(sessionsDir()).filter((f) => f.endsWith(".jsonl")).map((f) => join(sessionsDir(), f)) : []);

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-delegate-"));
  work = join(root, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(join(root, "home"), { recursive: true });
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
    // Every record, the chief's and each worker's, passes the hash check and the rebuild check (ADR-0013).
    checkRecords(recordFiles());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A chief as `qm serve` runs one: the folder's extensions loaded, so its tool set is a real session's. */
async function chief(options: { answers?: string[]; desktop?: boolean; permissionLevel?: "ask" | "allow-edits" | "yolo" } = {}) {
  const events: RunnerEvent[] = [];
  const sessionId = newSessionId();
  const settings = loadSettings(work);
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    settings,
    onEvent: (event) => events.push(event),
    readAnswer: async () => options.answers?.shift(),
    ...(options.desktop ? { onWorker: () => {} } : {}),
    extensions: await loadExtensions({ cwd: work, settings, model: "claude-sonnet-4-5", sessionId }),
    ...(options.permissionLevel ? { permissionLevel: options.permissionLevel } : {}),
  });
  return { s, events };
}

const recordOf = (id: string): SessionEvent[] => readEvents(join(sessionsDir(), `${id}.jsonl`));
const startOf = (events: SessionEvent[]) => events.find((e) => e.type === "session_start")!;
const toolNames = (events: SessionEvent[]) => (startOf(events).tools as { name: string }[]).map((t) => t.name);
/** Every worker's record: those whose `started_from` is a brief. */
const workers = () =>
  recordFiles()
    .map(readEvents)
    .filter((events) => events.find((e) => e.type === "started_from")?.kind === "brief");
const delegateResult = (events: RunnerEvent[]) => events.find((e) => e.type === "tool_result" && e.name === "delegate") as Extract<RunnerEvent, { type: "tool_result" }>;

test("a token-limited worker returns its last step and files read without another request", async () => {
  writeFileSync(join(work, "note.txt"), "Private file body");
  fake.script(
    { chunks: [], toolUse: { id: "delegate", name: "delegate", input: { jobs: [{ brief: "Review note.txt", tokenLimit: 50 }] } } },
    { chunks: [], match: "Review note.txt", toolUse: { id: "read-note", name: "read", input: { path: "note.txt" } }, usage: { input: 100, output: 5 } },
    { chunks: ["Acknowledged."] },
  );
  const { s, events } = await chief();
  await s.turn("go");
  s.end("user_exit");
  const { text } = delegateResult(events);
  expect(text).toContain("Files read: note.txt");
  expect(text).toContain("Last step: read succeeded");
  expect(text).not.toContain("no reply");
  expect(text).not.toContain("Private file body");
  expect(workers()[0]!.filter(e => e.type === "request")).toHaveLength(1);
  expect(workers()[0]!.find(e => e.type === "worker_report")?.text).toContain("Files read: note.txt");
});

test("a chief delegates one read-only job: the worker starts from a brief, without delegate, and its reply is the chief's result", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_d1", name: "delegate", input: { jobs: [{ brief: "Find where JOB-ALPHA is configured." }] } } },
    { chunks: ["JOB-ALPHA is set in ", "config.json."], match: "JOB-ALPHA", usage: { input: 30, output: 6 } },
    { chunks: ["The worker found it."] },
  );
  const { s, events } = await chief();
  expect(await s.turn("delegate it")).toBe(true);
  s.end("user_exit");

  // The chief: `delegate` last, after `tasks`; its result is the worker's reply under the job's heading.
  const chiefRecord = recordOf(s.record.sessionId);
  expect(toolNames(chiefRecord)).toEqual(["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"]);
  expect((startOf(chiefRecord).prompts as Record<string, string>)["tools/delegate.md"]).toBe("builtin");
  const result = delegateResult(events);
  expect(result.isError).toBe(false);

  const [worker] = workers();
  expect(workers()).toHaveLength(1);
  const workerId = String(startOf(worker!).sessionId);
  expect(result.text).toBe(`## Job 1 of 1 (worker ${workerId}, anthropic/claude-sonnet-4-5)\n\nJOB-ALPHA is set in config.json.`);

  // The worker: `started_from` right after `session_start`, a brief, not a Handoff.
  const framing = normalizeText(BUILTIN_PROMPTS["WORKER.md"]!);
  expect(worker![1]).toMatchObject({
    type: "started_from",
    kind: "brief",
    chief: s.record.sessionId,
    toolCallId: "call_d1",
    job: 1,
    access: "read",
    prompt: { name: "WORKER.md", source: "builtin", hash: sha256(framing) },
  });
  expect(worker![1]!.sessionId).toBeUndefined();
  // Its first message is the brief, framed by WORKER.md.
  const first = worker!.find((e) => e.type === "user_message")!;
  const firstText = (first.message as any).content[0].text as string;
  expect(firstText).toContain("You are a worker.");
  expect(firstText).toContain("Find where JOB-ALPHA is configured.");
  expect(firstText).toContain("This is a read-only job");
  expect(worker![1]!.text).toBe(firstText);
  // Its tools are the chief's minus `delegate`.
  expect(toolNames(worker!)).toEqual(toolNames(chiefRecord).filter((name) => name !== "delegate"));
  expect(worker!.find((e) => e.type === "turn_usage")).toMatchObject({ tokens: { input: 30, output: 6 } });
  expect(worker!.at(-1)).toMatchObject({ type: "session_end", reason: "reported" });
  // The worker's request carried no delegate tool.
  const workerRequest = fake.requests.find((r) => new TextDecoder().decode(r.bytes).includes("You are a worker."))!;
  expect(workerRequest.json.tools.map((t: any) => t.name)).not.toContain("delegate");
});

test("a read-only job's worker cannot write, even under yolo; the refusal is recorded", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_d2", name: "delegate", input: { jobs: [{ brief: "JOB-WRITE: write notes.txt." }] } } },
    { chunks: [], toolUse: { id: "call_w", name: "write", input: { path: "notes.txt", content: "x" } }, match: "JOB-WRITE" },
    { chunks: ["I could not write."], match: "JOB-WRITE" },
    { chunks: ["OK."] },
  );
  const { s } = await chief({ permissionLevel: "yolo" });
  await s.turn("go");
  s.end("user_exit");

  expect(existsSync(join(work, "notes.txt"))).toBe(false);
  const [worker] = workers();
  expect(worker!.find((e) => e.type === "permission")).toMatchObject({ toolCallId: "call_w", decision: "denied", by: "access", how: "access" });
  const result = worker!.find((e) => e.type === "tool_result")!;
  expect((result.message as any).content[0].text).toContain("read-only job");
});

test("three jobs run at the same time, each worker on its own model with its own record and usage; the replies are labelled per job", async () => {
  fake.script(
    {
      chunks: [],
      toolUse: {
        id: "call_d3",
        name: "delegate",
        input: {
          jobs: [
            { brief: "JOB-ONE: look at a." },
            { brief: "JOB-TWO: look at b.", model: "anthropic/claude-haiku-4-5" },
            { brief: "JOB-THREE: look at c." },
          ],
        },
      },
    },
    // Each worker's reply is held until all three requests have arrived: run one after another, they never would.
    { chunks: ["One ", "done."], match: "JOB-ONE", holdLast: true, usage: { input: 11, output: 1 } },
    { chunks: ["Two ", "done."], match: "JOB-TWO", holdLast: true, usage: { input: 22, output: 2 } },
    { chunks: ["Three ", "done."], match: "JOB-THREE", holdLast: true, usage: { input: 33, output: 3 } },
    { chunks: ["All three reported."] },
  );
  const { s, events } = await chief();
  const turn = s.turn("split it");
  const deadline = Date.now() + 10_000;
  while (fake.requests.length < 4) {
    if (Date.now() > deadline) throw new Error(`only ${fake.requests.length} requests arrived: the workers did not run at the same time`);
    await Bun.sleep(10);
  }
  fake.release();
  expect(await turn).toBe(true);
  s.end("user_exit");

  const found = workers();
  expect(found).toHaveLength(3);
  const byJob = new Map(found.map((events) => [Number(events[1]!.job), events]));
  expect([...byJob.keys()].sort()).toEqual([1, 2, 3]);
  expect(startOf(byJob.get(1)!).model).toBe("claude-sonnet-4-5");
  expect(startOf(byJob.get(2)!).model).toBe("claude-haiku-4-5");
  expect(startOf(byJob.get(3)!).model).toBe("claude-sonnet-4-5");
  for (const [job, input] of [[1, 11], [2, 22], [3, 33]] as const) {
    expect(byJob.get(job)!.find((e) => e.type === "turn_usage")).toMatchObject({ tokens: { input } });
  }
  const ids = [1, 2, 3].map((job) => String(startOf(byJob.get(job)!).sessionId));
  expect(new Set(ids).size).toBe(3);
  expect(delegateResult(events).text).toBe(
    [
      `## Job 1 of 3 (worker ${ids[0]}, anthropic/claude-sonnet-4-5)\n\nOne done.`,
      `## Job 2 of 3 (worker ${ids[1]}, anthropic/claude-haiku-4-5)\n\nTwo done.`,
      `## Job 3 of 3 (worker ${ids[2]}, anthropic/claude-sonnet-4-5)\n\nThree done.`,
    ].join("\n\n"),
  );
});

test("an unknown model is refused as an error result, and no worker starts", async () => {
  fake.script(
    {
      chunks: [],
      toolUse: { id: "call_d4", name: "delegate", input: { jobs: [{ brief: "a" }, { brief: "b", model: "anthropic/claude-no-such-model" }] } },
    },
    { chunks: ["I will pick another model."] },
  );
  const { s, events } = await chief();
  await s.turn("go");
  s.end("user_exit");

  const result = delegateResult(events);
  expect(result.isError).toBe(true);
  expect(result.text).toContain("No worker was started.");
  expect(result.text).toContain("Job 2: anthropic/claude-no-such-model is not a model anthropic offers here.");
  expect(workers()).toHaveLength(0);
  expect(recordFiles()).toHaveLength(1);
});

test("a continued chief whose record lacks delegate does not get it (ADR-0006)", async () => {
  // Started while workers were off: its tool set has no delegate.
  writeFileSync(join(root, "home", "config.json"), JSON.stringify({ workers: { enabled: false } }));
  fake.script({ chunks: ["Hi."] });
  const { s } = await chief();
  await s.turn("hello");
  s.end("user_exit");
  expect(toolNames(recordOf(s.record.sessionId))).not.toContain("delegate");

  // Workers on again: the continued session still sends its recorded tools, without delegate.
  writeFileSync(join(root, "home", "config.json"), JSON.stringify({ workers: { enabled: true } }));
  fake.script({ chunks: ["Again."] });
  const continued = await continueSession(s.record.sessionId, { onEvent: () => {} });
  await continued.turn("more");
  continued.end("user_exit");
  expect(fake.requests.at(-1)!.json.tools.map((t: any) => t.name)).not.toContain("delegate");
  expect(fake.requests.at(-1)!.json.tools.map((t: any) => t.name)).toEqual(fake.requests[0]!.json.tools.map((t: any) => t.name));
});

test("a continued chief whose record has delegate keeps it, in its place", async () => {
  fake.script({ chunks: ["Hi."] });
  const { s } = await chief();
  await s.turn("hello");
  s.end("user_exit");
  fake.script({ chunks: ["Again."] });
  const continued = await continueSession(s.record.sessionId, { onEvent: () => {} });
  await continued.turn("more");
  continued.end("user_exit");
  expect(fake.requests[1]!.json.tools).toEqual(fake.requests[0]!.json.tools);
  expect(fake.requests[1]!.json.tools.at(-1).name).toBe("delegate");
});

test("a session with no extensions still gets delegate, last", async () => {
  fake.script({ chunks: ["Hi."] });
  const s = new Session({ connection: await connect("anthropic", "claude-sonnet-4-5"), cwd: work, onEvent: () => {}, extensions: noExtensions(newSessionId()) });
  await s.turn("hello");
  s.end("user_exit");
  expect(fake.requests[0]!.json.tools.at(-1).name).toBe("delegate");
});

// ---------------------------------------------------------------- pure

test("a chief enforces allowed worker models and reserves whole batches across calls", async () => {
  writeFileSync(join(root, "home", "config.json"), JSON.stringify({
    models: { roles: { review: "anthropic/claude-haiku-4-5" } },
    workers: { maxPerRun: 1, allowedModels: ["anthropic/claude-sonnet-4-5"] },
  }));
  const call = (id: string, jobs: object[]) => ({ chunks: [], toolUse: { id, name: "delegate", input: { jobs } } });
  fake.script(
    call("blocked", [{ brief: "no", model: "codex/gpt-6-luna" }]),
    call("role", [{ brief: "review", model: "review" }]),
    call("too_many", [{ brief: "one" }, { brief: "two" }]),
    call("allowed", [{ brief: "SINGLE-JOB" }]),
    { chunks: ["Done."], match: "SINGLE-JOB" },
    call("again", [{ brief: "extra" }]),
    { chunks: ["Finished."] },
  );
  const { s, events } = await chief();
  await s.turn("verify worker limits");
  s.end("user_exit");
  expect(workers()).toHaveLength(1);
  const results = events.filter(e => e.type === "tool_result");
  expect(results.map(r => r.isError)).toEqual([true, true, true, false, true]);
  expect(results[1]!.text).toContain("workers.allowedModels");
  expect(results[0]!.text).toContain("workers.allowedModels");
  expect(results[4]!.text).toContain("workers.maxPerRun");
});

import { delegateTool } from "../src/workers/delegate.ts";
import { RunningWorkers } from "../src/workers/running.ts";
import { combinedView } from "../src/serve/combined-api.ts";

test("one worker's report or shutdown failure preserves sibling reports and cleans the registry", async () => {
  const running = new RunningWorkers();
  const events: RunnerEvent[] = [];
  let ended = 0;
  const delegate = delegateTool(() => ({
    sessionId: newSessionId(), cwd: work, settings: loadSettings(work), permissionLevel: "ask",
    model: { provider: "anthropic", model: "claude-sonnet-4-5" }, workers: running, emit: event => events.push(event),
    newSession(options) {
      const job = options.startedFrom?.kind === "brief" ? options.startedFrom.job : 0;
      return {
        turn: async () => true, lastReply: () => `reply ${job}`, interrupt() {}, stopAfterStep() {}, checks: [],
        verdict() { throw new Error(); }, async runChecks() { throw new Error(); },
        record: { sessionId: newSessionId(), append() { if (job === 1) throw new Error("disk full"); } },
        end() { ended++; if (job === 2) throw new Error("shutdown failed"); },
      };
    },
  }), {});
  const result = await delegate.execute("batch", { jobs: [1, 2, 3].map(i => ({ brief: `task ${i}` })) }, undefined);
  expect(result.details).toMatchObject({ workers: [{ ok: false }, { ok: false }, { ok: true }] });
  expect(JSON.stringify(result.content)).toContain("reply 3");
  expect(ended).toBe(3);
  expect(events.filter(e => e.type === "worker_ended")).toHaveLength(3);
  expect(running.list()).toEqual([]);
});

test("an interrupted detached assignment no longer stays pending after recovery", async () => {
  const events: SessionEvent[] = [
    { seq: 0, time: "", type: "tool_result", message: { toolCallId: "batch", toolName: "delegate", details: { pending: true } } },
    { seq: 1, time: "", type: "session_resumed", recovered: { unanswered: 0 } },
  ];
  expect(await combinedView(events, "batch")).toMatchObject({ pending: false, problem: expect.stringContaining("interrupted") });
});

test("a detached worker's report reaches the next request after a tool, not after the chief finishes", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "batch", name: "delegate", input: { jobs: [{ brief: "Look around" }] } } },
    { chunks: ["worker ready", " report-marker"], holdLast: true },
    { chunks: ["Looking", " now"], chunkDelayMs: 400, toolUse: { id: "list", name: "ls", input: {} } },
    { chunks: ["Combined"] },
    { chunks: ["Late"] },
  );
  const { s } = await chief({ desktop: true });
  const turn = s.turn("delegate this");
  const waitFor = async (count: number) => {
    const until = Date.now() + 4000;
    while (fake.requests.length < count && Date.now() < until) await Bun.sleep(10);
    expect(fake.requests.length).toBe(count);
  };
  await waitFor(2);
  s.queue.add("also list files", "steer");
  await waitFor(3);
  fake.release();
  await turn;
  s.end("user_exit");
  expect(JSON.stringify(fake.requests[3]?.json.messages)).toContain("report-marker");
  expect(fake.requests).toHaveLength(4);
  expect(recordOf(s.record.sessionId).filter(e => e.type === "desktop_workers")).toHaveLength(1);
}, 15000);

for (const [name, answer] of [["shell", "y"], ["shell", "n"], ["web_search", "n"]] as const) test(`read worker asks chief for ${name} even under yolo: ${answer}`, async () => {
  fake.script(
    { chunks: [], toolUse: { id: "d", name: "delegate", input: { jobs: [{ brief: "JOB-SHELL: check output" }] } } },
    { chunks: [], match: "JOB-SHELL", toolUse: { id: "cmd", name, input: name === "web_search" ? { query: "Bun docs" } : { command: "echo approved", summary: "Check worker output" } } },
    { chunks: ["Finished"], match: "JOB-SHELL" },
    { chunks: ["OK"] },
  );
  const { s, events } = await chief({ desktop: true, permissionLevel: "yolo", answers: [answer] });
  await s.turn("go");
  s.end("user_exit");
  expect(events.find(e => e.type === "permission_asked")).toMatchObject({ toolCallId: "cmd", name, worker: { job: 1 } });
  expect(workers()[0]!.find(e => e.type === "permission")).toMatchObject({ decision: answer === "y" ? "allowed" : "denied", by: "user" });
});
