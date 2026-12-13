import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { loadExtensions } from "../src/extensions.ts";
import { connect } from "../src/gateway.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { Session } from "../src/runner.ts";
import { loadSettings } from "../src/settings.ts";
import { reportText, splitOpenQuestions } from "../src/workers/jobs.ts";
import { promptGate } from "../src/workers/delegate.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

// Chief and workers (milestone ten, tickets 03 to 05): writing workers in worktrees, prompts routed to the
// chief, reports with evidence, limits, and cancelling. A real git repository; the fake provider.

let fake: FakeProvider;
let root: string;
let work: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };
const sessionsDir = () => join(root, "home", "sessions");
const recordFiles = () => (existsSync(sessionsDir()) ? readdirSync(sessionsDir()).filter((f) => f.endsWith(".jsonl")).map((f) => join(sessionsDir(), f)) : []);

function git(...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", work, ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-delegate-write-"));
  work = join(root, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(join(root, "home"), { recursive: true });
  process.env.QM_HOME = join(root, "home");
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(work, "app.txt"), "one\ntwo\n");
  git("add", ".");
  git("commit", "-q", "-m", "start");
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  for (const [key, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.base], ["QM_AGENTS_HOME", saved.agents]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    // Every record, the chief's and each worker's, passes the rebuild check (ADR-0013).
    checkRecords(recordFiles());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

type Level = "ask" | "allow-edits" | "yolo";

async function chief(options: { permissionLevel?: Level; answers?: string[] } = {}) {
  const events: RunnerEvent[] = [];
  const sessionId = newSessionId();
  const settings = loadSettings(work);
  const answers = [...(options.answers ?? [])];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    settings,
    onEvent: (event) => events.push(event),
    extensions: await loadExtensions({ cwd: work, settings, model: "claude-sonnet-4-5", sessionId }),
    permissionLevel: options.permissionLevel ?? "ask",
    readAnswer: async () => answers.shift(),
  });
  return { s, events };
}

const workers = () =>
  recordFiles()
    .map(readEvents)
    .filter((events) => events.find((e) => e.type === "started_from")?.kind === "brief");
const startOf = (events: SessionEvent[]) => events.find((e) => e.type === "session_start")!;
const delegateResult = (events: RunnerEvent[]) => events.find((e) => e.type === "tool_result" && e.name === "delegate") as Extract<RunnerEvent, { type: "tool_result" }>;
const delegateDetails = (s: Session) => {
  const result = readEvents(s.record.path).find((e) => e.type === "tool_result" && (e.message as any).toolName === "delegate")!;
  return (result.message as any).details.workers as any[];
};
async function until(what: string, ok: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!ok()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

test("a write job runs in its own worktree from the chief's HEAD; the chief's folder is untouched; the report carries its reply, open questions, checks and diff", async () => {
  mkdirSync(join(work, ".quartermaster"), { recursive: true });
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: { list: [{ name: "typecheck", command: "Write-Output 'no errors'; exit 0" }] } }));
  fake.script(
    { chunks: [], toolUse: { id: "call_dw", name: "delegate", input: { jobs: [{ brief: "JOB-WRITE: add feature.txt and change app.txt.", access: "write", files: ["app.txt"] }] } } },
    { chunks: [], toolUse: { id: "w1", name: "write", input: { path: "feature.txt", content: "new feature\n" } }, match: "JOB-WRITE" },
    { chunks: [], toolUse: { id: "w2", name: "read", input: { path: "app.txt" } }, match: "JOB-WRITE" },
    { chunks: [], toolUse: { id: "w3", name: "edit", input: { path: "app.txt", oldText: "two", newText: "TWO" } }, match: "JOB-WRITE" },
    { chunks: ["Added feature.txt and changed app.txt.\n\n## Open questions\n\n- Should TWO be lower case?"], match: "JOB-WRITE" },
    { chunks: ["Thanks."] },
  );
  const { s, events } = await chief({ permissionLevel: "yolo" });
  expect(await s.turn("delegate it")).toBe(true);
  s.end("user_exit");

  // The chief's folder: as it was.
  expect(existsSync(join(work, "feature.txt"))).toBe(false);
  expect(readFileSync(join(work, "app.txt"), "utf8")).toBe("one\ntwo\n");
  expect(git("status", "--porcelain", "--untracked-files=no")).toBe("");

  const [worker] = workers();
  const workerId = String(startOf(worker!).sessionId);
  const short = workerId.split("-").at(-1)!;
  const head = git("rev-parse", "HEAD");
  // Its worktree, recorded in its session_start with the commit it started from.
  const worktree = startOf(worker!).worktree as { path: string; branch: string; startHead: string; repo: string };
  expect(worktree).toMatchObject({ branch: `qm/${short}`, startHead: head });
  expect(startOf(worker!).cwd).toBe(worktree.path);
  expect(readFileSync(join(worktree.path, "feature.txt"), "utf8")).toBe("new feature\n");
  expect(readFileSync(join(worktree.path, "app.txt"), "utf8")).toBe("one\nTWO\n");
  expect(worker![1]).toMatchObject({ kind: "brief", access: "write", files: ["app.txt"], timeLimitMinutes: 30 });
  const first = ((worker!.find((e) => e.type === "user_message")!.message as any).content[0].text) as string;
  expect(first).toContain("Files in scope: app.txt");
  expect(first).toContain(`on branch qm/${short}`);

  // The checks ran in the worktree, before it reported.
  expect(worker!.filter((e) => e.type === "check_run").length).toBeGreaterThan(0);

  const result = delegateResult(events);
  expect(result.isError).toBe(false);
  expect(result.text).toStartWith(`## Job 1 of 1 (worker ${workerId}, anthropic/claude-sonnet-4-5)\n\nAdded feature.txt and changed app.txt.\n\n### Open questions\n\n- Should TWO be lower case?\n\n### Checks\n\n`);
  expect(result.text).toContain("all 1 pass; verified.");
  expect(result.text).toContain(`### Changes\n\nWorktree ${worktree.path}, branch qm/${short}, from ${head.slice(0, 12)}.`);
  expect(result.text).toContain("-two\n+TWO");
  expect(result.text).toContain("+++ b/feature.txt\n@@ -0,0 +1 @@\n+new feature");
  // The chief's result is what the worker's record says it reported.
  const reported = worker!.find((e) => e.type === "worker_report")!;
  expect(result.text).toBe(`## Job 1 of 1 (worker ${workerId}, anthropic/claude-sonnet-4-5)\n\n${reported.text}`);
  expect(worker!.at(-1)).toMatchObject({ type: "session_end", reason: "reported" });
  expect(delegateDetails(s)[0]).toMatchObject({ sessionId: workerId, access: "write", ok: true, worktree: { path: worktree.path, branch: `qm/${short}`, startHead: head } });
  // The chief's client heard it start and end.
  expect(events.find((e) => e.type === "worker_started")).toMatchObject({ toolCallId: "call_dw", job: 1, workerId, access: "write", worktree: { branch: `qm/${short}` } });
  expect(events.find((e) => e.type === "worker_ended")).toMatchObject({ workerId, outcome: "reported" });
});

test("a writing worker's prompt goes to the chief, labelled; answered there, and an always rule is saved in the chief's folder, not the worktree", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_dp", name: "delegate", input: { jobs: [{ brief: "JOB-ASK: write notes.txt.", access: "write" }] } } },
    { chunks: [], toolUse: { id: "wa", name: "write", input: { path: "notes.txt", content: "hello\n" } }, match: "JOB-ASK" },
    { chunks: ["Wrote notes.txt."], match: "JOB-ASK" },
    { chunks: ["Done."] },
  );
  const { s, events } = await chief({ permissionLevel: "ask", answers: ["a"] });
  await s.turn("go");
  s.end("user_exit");

  const [worker] = workers();
  const workerId = String(startOf(worker!).sessionId);
  const asked = events.find((e) => e.type === "permission_asked") as Extract<RunnerEvent, { type: "permission_asked" }>;
  expect(asked).toMatchObject({ toolCallId: "wa", name: "write", worker: { id: workerId, job: 1 } });
  expect(events.find((e) => e.type === "permission_decided" && e.toolCallId === "wa")).toMatchObject({ decision: "allowed", by: "user", worker: { id: workerId, job: 1 } });
  // The decision is recorded in the worker's record; the chief's record holds none of it.
  expect(worker!.find((e) => e.type === "permission")).toMatchObject({ toolCallId: "wa", decision: "allowed", by: "user" });
  expect(readEvents(s.record.path).some((e) => e.type === "permission" && e.toolCallId === "wa")).toBe(false);
  // The rule went to the chief's project file; the worktree has the file it wrote and nothing else.
  expect(JSON.parse(readFileSync(join(work, ".quartermaster", "permissions.json"), "utf8"))).toMatchObject({ rules: [{ tool: "write" }] });
  const path = (startOf(worker!).worktree as { path: string }).path;
  expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("hello\n");
  expect(existsSync(join(path, ".quartermaster", "permissions.json"))).toBe(false);
  expect(existsSync(join(work, "notes.txt"))).toBe(false);
  expect(delegateResult(events).text).toContain("+++ b/notes.txt");
});

test("two writing workers' prompts reach the chief one at a time", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_d2", name: "delegate", input: { jobs: [{ brief: "JOB-P1: write a.txt.", access: "write" }, { brief: "JOB-P2: write b.txt.", access: "write" }] } } },
    { chunks: [], toolUse: { id: "p1", name: "write", input: { path: "a.txt", content: "a" } }, match: "JOB-P1" },
    { chunks: [], toolUse: { id: "p2", name: "write", input: { path: "b.txt", content: "b" } }, match: "JOB-P2" },
    { chunks: ["A."], match: "JOB-P1" },
    { chunks: ["B."], match: "JOB-P2" },
    { chunks: ["Both."] },
  );
  // Each answer is given only once its prompt is the one waiting: a second prompt asked before the first is decided fails the test.
  let open = 0;
  let most = 0;
  const events: RunnerEvent[] = [];
  const sessionId = newSessionId();
  const settings = loadSettings(work);
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    settings,
    onEvent: (event) => {
      events.push(event);
      if (event.type === "permission_asked") most = Math.max(most, ++open);
      if (event.type === "permission_decided" && event.worker) open--;
    },
    extensions: await loadExtensions({ cwd: work, settings, model: "claude-sonnet-4-5", sessionId }),
    permissionLevel: "ask",
    readAnswer: async () => {
      await Bun.sleep(50);
      return "y";
    },
  });
  await s.turn("go");
  s.end("user_exit");
  expect(events.filter((e) => e.type === "permission_asked").map((e) => (e as any).worker.job).sort()).toEqual([1, 2]);
  expect(most).toBe(1);
});

test("a token limit stops a worker at the next turn boundary; it reports what it has, marked stopped", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_dt", name: "delegate", input: { jobs: [{ brief: "JOB-TOKENS: write t.txt.", access: "write", tokenLimit: 50 }] } } },
    { chunks: [], toolUse: { id: "t1", name: "write", input: { path: "t.txt", content: "partial\n" } }, match: "JOB-TOKENS", usage: { input: 100, output: 5 } },
    { chunks: ["The chief carries on."] },
  );
  const { s, events } = await chief({ permissionLevel: "yolo" });
  await s.turn("go");
  s.end("user_exit");

  const [worker] = workers();
  // One request: the call it made ran, and no further request was sent.
  expect(worker!.filter((e) => e.type === "request")).toHaveLength(1);
  expect(worker!.find((e) => e.type === "tool_result")).toBeDefined();
  const text = delegateResult(events).text;
  expect(text).toContain("(Stopped at its token limit of 50 tokens; this is what the worker had.)");
  expect(text).toContain("+partial");
  expect(worker!.find((e) => e.type === "worker_report")).toMatchObject({ stopped: "tokens" });
  expect(delegateDetails(s)[0]).toMatchObject({ stopped: "tokens", ok: false });
  expect(events.find((e) => e.type === "worker_ended")).toMatchObject({ outcome: "stopped", stopped: "tokens" });
});

test("a time limit stops a worker at the next turn boundary", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_dm", name: "delegate", input: { jobs: [{ brief: "JOB-TIME: look.", timeLimitMinutes: 0.002 }] } } },
    { chunks: ["Looking", ""], toolUse: { id: "m1", name: "ls", input: {} }, match: "JOB-TIME", holdLast: true },
    { chunks: ["The chief carries on."] },
  );
  const { s, events } = await chief();
  const turn = s.turn("go");
  await until("the worker's request", () => fake.requests.length >= 2);
  // Past its 120 ms limit while its reply is held.
  await Bun.sleep(300);
  fake.release();
  await turn;
  s.end("user_exit");
  const [worker] = workers();
  expect(worker!.filter((e) => e.type === "request")).toHaveLength(1);
  expect(delegateResult(events).text).toContain("(Stopped at its time limit of 0.002 minutes; this is what the worker had.)");
  expect(worker!.find((e) => e.type === "worker_report")).toMatchObject({ stopped: "time" });
});

test("a worker at the Handoff threshold reports instead of handing off", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_dc", name: "delegate", input: { jobs: [{ brief: "JOB-FULL: look." }] } } },
    { chunks: [], toolUse: { id: "c1", name: "ls", input: {} }, match: "JOB-FULL", usage: { input: 150_000, output: 5 } },
    { chunks: ["The chief carries on."] },
  );
  const { s, events } = await chief();
  await s.turn("go");
  s.end("user_exit");
  const [worker] = workers();
  expect(worker!.filter((e) => e.type === "request")).toHaveLength(1);
  expect(delegateResult(events).text).toContain("Stopped with its context at the Handoff threshold (50%)");
  expect(worker!.some((e) => e.type === "started_from" && e.kind !== "brief")).toBe(false);
  expect(worker!.at(-1)).toMatchObject({ type: "session_end", reason: "reported" });
});

test("cancelling a worker stops it; its worktree and record are kept, and the chief's result says it was cancelled, with what it had", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "call_dx", name: "delegate", input: { jobs: [{ brief: "JOB-CANCEL: write c.txt then more.", access: "write" }] } } },
    { chunks: [], toolUse: { id: "x1", name: "write", input: { path: "c.txt", content: "kept\n" } }, match: "JOB-CANCEL" },
    { chunks: ["Still ", "going"], match: "JOB-CANCEL", holdLast: true },
    { chunks: ["The chief carries on."] },
  );
  const { s, events } = await chief({ permissionLevel: "yolo" });
  const turn = s.turn("go");
  await until("the worker's second request", () => fake.requests.length >= 3);
  const [running] = s.workers.list();
  expect(running).toMatchObject({ toolCallId: "call_dx", job: 1, access: "write", cancelling: false });
  expect(s.workers.cancel(running!.workerId)).toBe("cancelled");
  expect(s.workers.cancel("no-such-worker")).toBe("unknown");
  await turn;
  s.end("user_exit");
  expect(s.workers.list()).toEqual([]);

  const [worker] = workers();
  expect(worker!.find((e) => e.type === "interrupt")).toBeDefined();
  expect(worker!.at(-1)).toMatchObject({ type: "session_end", reason: "cancelled" });
  expect(worker!.find((e) => e.type === "worker_report")).toMatchObject({ cancelled: true });
  const path = running!.worktree!.path;
  expect(readFileSync(join(path, "c.txt"), "utf8")).toBe("kept\n");
  const text = delegateResult(events).text;
  expect(text).toContain("(Cancelled by the developer; this is what the worker had.)");
  expect(text).toContain("+kept");
  expect(delegateDetails(s)[0]).toMatchObject({ cancelled: true, worktree: { path, startHead: git("rev-parse", "HEAD") } });
  expect(events.find((e) => e.type === "worker_ended")).toMatchObject({ outcome: "cancelled" });
  // The branch is still there, for an accept or a discard later.
  expect(git("branch", "--list", running!.worktree!.branch)).toContain(running!.worktree!.branch);
});

// ---------------------------------------------------------------- pure

test("open questions are taken out of the reply, to the next heading as high", () => {
  expect(splitOpenQuestions("Done.\n\n## Open questions\n- a?\n- b?\n\n## Notes\nx")).toEqual({ body: "Done.\n\n## Notes\nx", questions: "- a?\n- b?" });
  expect(splitOpenQuestions("Done.\nOpen questions:\n- a?")).toEqual({ body: "Done.", questions: "- a?" });
  expect(splitOpenQuestions("Done.")).toEqual({ body: "Done." });
});

test("a write job's report: reply, open questions, checks, then its diff in a fence longer than any it holds", () => {
  const text = reportText({
    job: 1,
    provider: "anthropic",
    model: "m",
    access: "write",
    reply: "Did it.\n\n## Open questions\n\n- x?",
    checks: "verified.",
    worktree: { path: "W", branch: "qm/a", startHead: "0123456789abcdef" },
    diff: "+```js\n",
  });
  expect(text).toBe("Did it.\n\n### Open questions\n\n- x?\n\n### Checks\n\nverified.\n\n### Changes\n\nWorktree W, branch qm/a, from 0123456789ab.\n\n````diff\n+```js\n````");
  expect(reportText({ job: 1, provider: "p", model: "m", access: "write", reply: "Nothing.", worktree: { path: "W", branch: "b", startHead: "s" }, diff: "" })).toBe(
    "Nothing.\n\n### Checks\n\nNo checks are configured for this project.\n\n### Changes\n\nWorktree W, branch b, from s. No changes.",
  );
});

test("the prompt gate runs one ask at a time, in order, a failure not stopping the next", async () => {
  const gate = promptGate();
  const order: string[] = [];
  const slow = (name: string, ms: number, fail = false) => () =>
    new Promise<string>((resolve, reject) => {
      order.push(`start ${name}`);
      setTimeout(() => {
        order.push(`end ${name}`);
        fail ? reject(new Error(name)) : resolve(name);
      }, ms);
    });
  const results = await Promise.allSettled([gate(slow("a", 30, true)), gate(slow("b", 5)), gate(slow("c", 1))]);
  expect(order).toEqual(["start a", "end a", "start b", "end b", "start c", "end c"]);
  expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
});

test("cancelling during a writer baseline stops before its first generation or write", async () => {
  const ready = join(root, "worker-ready");
  mkdirSync(join(work, ".quartermaster"), {recursive: true});
  const command = `if ((Get-Location).Path -ne '${work.replaceAll("'", "''")}') { Set-Content -LiteralPath '${ready.replaceAll("'", "''")}' -Value ready; Start-Sleep 5 }; exit 0`;
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({checks: [{name: "initial", command}]}));
  // A brief is also in the chief's request history. Only the worker sees the framing.
  const match = "You are a worker. Another session, the chief";
  fake.script(
    {chunks: [], toolUse: {id: "job", name: "delegate", input: {jobs: [{brief: "Write c.txt.", access: "write"}]}}},
    {chunks: [], match, toolUse: {id: "late", name: "write", input: {path: "c.txt", content: "too late"}}},
    {chunks: ["Worker finished."], match},
    {chunks: ["The chief carries on."]},
  );
  const {s} = await chief({permissionLevel: "yolo"});
  const turn = s.turn("go");
  await until("the worker baseline", () => existsSync(ready));
  const [running] = s.workers.list();
  expect(s.workers.cancel(running!.workerId)).toBe("cancelled");
  await turn;
  s.end("user_exit");
  const [worker] = workers();
  expect(worker!.filter(e => ["request", "tool_call", "file_changed"].includes(e.type))).toHaveLength(0);
  expect(worker!.at(-1)).toMatchObject({type: "session_end", reason: "cancelled"});
  expect(fake.requests).toHaveLength(2);
  expect(existsSync(join(running!.worktree!.path, "c.txt"))).toBe(false);
  expect(existsSync(join(work, "c.txt"))).toBe(false);
});
