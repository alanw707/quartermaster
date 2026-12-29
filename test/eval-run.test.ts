import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { costsMoney, runEvaluation, type RunFile } from "../src/eval/run.ts";
import { readRecord } from "../src/record.ts";
import pkg from "../package.json";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

/**
 * `qm eval run` (milestone nine, ticket 07) over the fake provider: a
 * temporary repository, a suite of tasks, scripted replies, real worktrees,
 * real checks, and the run.json they come to.
 */

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const MODEL = "claude-sonnet-4-5";

let fake: FakeProvider;
let root: string;
let home: string;
let repo: string;
let suite: string;
let runsDir: string;
let revision: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

/** A PowerShell check that passes when `file` is there and holds `text`. */
const holds = (name: string, file: string, text: string) => ({
  name,
  command: `if ((Test-Path ${file}) -and ((Get-Content ${file} -Raw).Trim() -eq '${text}')) { exit 0 } else { Write-Output '${file} is not ${text}'; exit 1 }`,
});

/** A PowerShell check that passes while `file` is not there. */
const absent = (name: string, file: string) => ({ name, command: `if (Test-Path ${file}) { exit 1 } else { exit 0 }` });

function writeTask(name: string, fields: Record<string, unknown>) {
  mkdirSync(join(suite, name), { recursive: true });
  writeFileSync(join(suite, name, "task.json"), JSON.stringify({ repo: repo, revision, ...fields }, null, 2));
}

/** The model writes `content` into `path`, then says it is done. */
const writesThenDone = (path: string, content: string) => [
  { chunks: [], toolUse: { id: `call_${path}`, name: "write", input: { path, content } }, usage: { input: 100, output: 20, cacheRead: 50 } },
  { chunks: ["Done: the check passes now."], usage: { input: 130, output: 10, cacheRead: 50 } },
];

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-eval-run-"));
  home = join(root, "home");
  process.env.QM_HOME = home;
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "value.txt"), "broken\n");
  writeFileSync(join(repo, "other.txt"), "wrong\n");
  git(repo, "add", ".");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "start");
  revision = git(repo, "rev-parse", "HEAD");
  // A later commit the trials must not see: they start at the task's revision.
  writeFileSync(join(repo, "value.txt"), "fixed\n");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-am", "later");
  suite = join(root, "suite");
  runsDir = join(root, "runs");
  writeTask("1-fixes", { prompt: "Write fixed.txt saying fixed.", checks: [holds("value", "fixed.txt", "fixed")] });
  writeTask("2-claims", { prompt: "Write answer.txt saying right.", checks: [holds("other", "answer.txt", "right")] });
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  for (const [key, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.base], ["QM_AGENTS_HOME", saved.agents]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    const sessions = join(home, "sessions");
    checkRecords(existsSync(sessions) ? readdirSync(sessions).filter((f) => f.endsWith(".jsonl")).map((f) => join(sessions, f)) : []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const io = () => {
  const said: string[] = [];
  const asked: string[] = [];
  return { said, asked, say: (line: string) => said.push(line), ask: async (q: string) => (asked.push(q), "n") };
};

/** No trial's worktree is left: the folder is empty and git lists only the main checkout. */
function expectNoWorktrees() {
  const dir = join(home, "worktrees");
  expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  expect(git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
}

test("a two-task suite: the fixed file is completed, the claimed-but-failing one a false claim; run.json says it all", async () => {
  fake.script(...writesThenDone("fixed.txt", "fixed"), ...writesThenDone("answer.txt", "wrong"));
  const out = io();
  const result = await runEvaluation({ suite, provider: "anthropic", model: MODEL, label: "baseline", runsDir, say: out.say, ask: out.ask });
  expect(result.ran).toBe(true);
  if (!result.ran) return;
  // The fake provider is on this machine: free, so nothing is asked.
  expect(out.asked).toEqual([]);
  const run = JSON.parse(readFileSync(result.path, "utf8")) as RunFile;
  expect(result.path).toBe(join(runsDir, run.id, "run.json"));
  expect(run).toMatchObject({
    format: 1,
    label: "baseline",
    provider: "anthropic",
    model: MODEL,
    harness: { version: pkg.version },
    settings: { trials: 1, permissionLevel: "yolo", keep: false },
    paid: false,
    tasks: [
      { name: "1-fixes", revision, checks: "task", timeoutMinutes: 30 },
      { name: "2-claims", revision, checks: "task", timeoutMinutes: 30 },
    ],
  });
  expect(run.harness.commit).toBeTruthy();
  expect(run.estimate).toBeUndefined();
  expect(run.endedAt).toBeTruthy();
  const [fixes, claims] = run.trials;
  expect(fixes).toMatchObject({
    task: "1-fixes",
    trial: 1,
    outcome: "completed",
    why: "verified",
    verified: true,
    checks: [{ name: "value", required: true, outcome: "pass", baseline: "fail" }],
    filesChanged: 1,
    interventions: 0,
    kept: false,
    requests: 2,
    tokens: { input: 230, output: 30, cacheRead: 100, cacheWrite: 0 },
    unpriced: [],
    settings: { checks: { baseline: true } },
  });
  expect(claims).toMatchObject({
    task: "2-claims",
    outcome: "false-claim",
    verified: false,
    whyNot: ["other failed (already failing at start)"],
    checks: [{ name: "other", outcome: "fail-preexisting", baseline: "fail" }],
    filesChanged: 1,
  });
  // The cost split: input, output and cache reads, adding up to the whole, in dollars.
  const cost = fixes!.cost;
  expect(cost).toHaveLength(1);
  expect(cost[0]).toMatchObject({ provider: "anthropic", unit: "USD" });
  expect(cost[0]!.input).toBeGreaterThan(0);
  expect(cost[0]!.output).toBeGreaterThan(0);
  expect(cost[0]!.cacheRead).toBeGreaterThan(0);
  expect(cost[0]!.amount).toBeCloseTo(cost[0]!.input + cost[0]!.output + cost[0]!.cacheRead + cost[0]!.cacheWrite, 10);
  expect(run.totals).toMatchObject({ trials: 2, outcomes: { completed: 1, "false-claim": 1, failed: 0, regression: 0, timeout: 0, error: 0 }, requests: 4 });
  expect(run.totals.cost[0]!.amount).toBeCloseTo(cost[0]!.amount + claims!.cost[0]!.amount, 10);
  // Each trial's session record is linked, ran in its worktree at the revision, and holds the checks.
  for (const trial of run.trials) {
    const events = readRecord(trial.record!, () => {});
    expect(events[0]).toMatchObject({ type: "session_start", sessionId: trial.sessionId });
    expect(events.find((e) => e.type === "workspace")).toMatchObject({ cwd: trial.worktree, git: { head: revision } });
    expect(events.filter((e) => e.type === "check_run").map((e) => e.baseline === true)).toEqual([true, false]);
  }
  // The worktrees are gone, and the main checkout is as it was.
  for (const trial of run.trials) expect(existsSync(trial.worktree!)).toBe(false);
  expectNoWorktrees();
  expect(existsSync(join(repo, "answer.txt"))).toBe(false);
  expect(out.said.at(-1)).toContain("2 trials: 1 completed, 1 false-claim");
});

test("a check passing at the revision that fails after the session is a regression; --keep keeps the worktree; trials repeat", async () => {
  rmSync(suite, { recursive: true });
  writeTask("breaks", { prompt: "Tidy up.", checks: [absent("tidy", "stray.txt")], timeoutMinutes: 5 });
  fake.script(...writesThenDone("stray.txt", "oops"), { chunks: ["Nothing to do."] });
  const result = await runEvaluation({ suite, provider: "anthropic", model: MODEL, trials: 2, keep: true, runsDir, ...io() });
  if (!result.ran) throw new Error("not run");
  const [first, second] = result.run.trials;
  expect(first).toMatchObject({ trial: 1, outcome: "regression", kept: true, checks: [{ outcome: "fail-new", baseline: "pass" }] });
  expect(first!.why).toContain("tidy failed (new)");
  // The second trial changed nothing and the check still passes: completed, in a clean worktree of its own.
  expect(second).toMatchObject({ trial: 2, outcome: "completed", filesChanged: 0, kept: true });
  expect(readFileSync(join(first!.worktree!, "stray.txt"), "utf8")).toBe("oops");
  expect(existsSync(join(second!.worktree!, "stray.txt"))).toBe(false);
  for (const trial of result.run.trials) git(repo, "worktree", "remove", "--force", trial.worktree!);
});

test("a session past its time limit is a timeout; a revision not in the repository is an error, and the run goes on", async () => {
  rmSync(suite, { recursive: true });
  writeTask("1-slow", { prompt: "Think.", checks: [holds("value", "value.txt", "fixed")], timeoutMinutes: 0.05 });
  writeTask("2-lost", { prompt: "Anything.", revision: "0".repeat(40) });
  fake.script({ chunks: ["Thinking", " forever"], holdLast: true });
  const result = await runEvaluation({ suite, provider: "anthropic", model: MODEL, runsDir, ...io() });
  if (!result.ran) throw new Error("not run");
  expect(result.run.trials.map((t) => t.outcome)).toEqual(["timeout", "error"]);
  expect(result.run.trials[1]!.why).toContain("is not a commit in");
  expectNoWorktrees();
});

test("a paid run prints an estimate from earlier runs and asks: no runs nothing", async () => {
  fake.script(...writesThenDone("fixed.txt", "fixed"), ...writesThenDone("answer.txt", "wrong"));
  const free = await runEvaluation({ suite, provider: "anthropic", model: MODEL, runsDir, ...io() });
  expect(free.ran).toBe(true);
  const requests = fake.requests.length;

  // As a provider elsewhere would be: paid.
  const declined = io();
  const no = await runEvaluation({ suite, provider: "anthropic", model: MODEL, trials: 3, runsDir, paid: true, say: declined.say, ask: declined.ask });
  expect(no).toEqual({ ran: false, reason: "not confirmed: nothing was run" });
  expect(declined.asked).toEqual(["Run it? [y/N] "]);
  expect(declined.said[0]).toMatch(/^qm: 6 trials \(2 tasks × 3\) on anthropic\/claude-sonnet-4-5: estimated cost \d+\.\d+ USD, from earlier runs of these tasks\.$/);
  expect(fake.requests.length).toBe(requests);
  expect(readdirSync(runsDir)).toHaveLength(1);

  // On another model, the cost is unknown; the earlier run still gives a token count.
  const other = io();
  await runEvaluation({ suite, provider: "anthropic", model: "claude-opus-4-1", runsDir, paid: true, say: other.say, ask: other.ask });
  expect(other.said[0]).toContain("estimated cost unknown (no earlier priced run on this model of 1-fixes, 2-claims); about 720 tokens from earlier runs of 2 of the 2 tasks");

});

test("a paid run prints an estimate with --yes but does not ask", async () => {
  const options = { suite: join(suite, "1-fixes"), provider: "anthropic", model: MODEL, runsDir } as const;
  fake.script(...writesThenDone("fixed.txt", "fixed"), ...writesThenDone("fixed.txt", "fixed"));
  await runEvaluation({ ...options, ...io() });
  const yes = io();
  const ran = await runEvaluation({ ...options, paid: true, yes: true, ...yes });
  expect(yes.said[0]).toContain("estimated cost");
  expect(yes.asked).toEqual([]);
  expect(ran.ran && ran.run.paid).toBe(true);
  expect(ran.ran && ran.run.estimate?.cost?.[0]?.unit).toBe("USD");
});

test("only a provider on this machine is free", () => {
  const at = (baseUrl: string) => costsMoney({ model: { baseUrl } as never });
  expect(at("http://localhost:4000")).toBe(false);
  expect(at("http://127.0.0.1:4000")).toBe(false);
  expect(at("http://[::1]:4000")).toBe(false);
  expect(at("https://api.anthropic.com")).toBe(true);
  expect(at("https://api.githubcopilot.com")).toBe(true);
});

test("qm eval run from the command line: the suite runs, each trial's line is printed, run.json is written", async () => {
  fake.script(...writesThenDone("fixed.txt", "fixed"), ...writesThenDone("answer.txt", "wrong"));
  const child = Bun.spawn([process.execPath, "run", CLI, "eval", "run", suite, "--model", `anthropic/${MODEL}`, "--out", runsDir], {
    cwd: root,
    env: { ...process.env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  child.stdin.end();
  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(stderr).toContain("qm: 1-fixes #1: completed (verified)");
  expect(stderr).toContain("qm: 2-claims #1: false-claim");
  expect(stderr).not.toContain("Run it?");
  expect(code).toBe(0);
  const [id] = readdirSync(runsDir);
  const run = JSON.parse(readFileSync(join(runsDir, id!, "run.json"), "utf8")) as RunFile;
  expect(run.trials.map((t) => t.outcome)).toEqual(["completed", "false-claim"]);
  expectNoWorktrees();
  // Arguments that will not do are refused before anything runs.
  const bad = Bun.spawnSync([process.execPath, "run", CLI, "eval", "run", suite, "--trials", "0", "--model", `anthropic/${MODEL}`], { cwd: root, env: { ...process.env } });
  expect(bad.exitCode).toBe(1);
  expect(bad.stderr.toString()).toContain("--trials takes a whole number from 1 to 100");
});

test("trial accounting includes the worker's own output exactly once", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "delegate1", name: "delegate", input: { jobs: [{ brief: "Review the fixture" }] } }, usage: { input: 100, output: 10 } },
    { chunks: ["Reviewed."], usage: { input: 200, output: 80 } },
    { chunks: ["Done."], usage: { input: 300, output: 20 } },
  );
  const result = await runEvaluation({ suite: join(suite, "1-fixes"), provider: "anthropic", model: MODEL, runsDir, ...io() });
  expect(result.ran).toBe(true);
  if (!result.ran) return;
  expect(result.run.trials[0]).toMatchObject({ accounting: { workers: 1, models: ["anthropic/" + MODEL], complete: true }, requests: 3, tokens: { output: 110 } });
  expect(result.run.totals.tokens.output).toBe(110);
}, 30_000);

test("an explicit recovery prompt gets one correction turn after a required regression", async () => {
  writeTask("recover", { prompt: "Fix it.", recoveryPrompt: "Correct the failed check.", checks: [absent("tidy", "stray.txt")] });
  fake.script(...writesThenDone("stray.txt", "oops"), { chunks: ["Still broken."] });
  const result = await runEvaluation({ suite: join(suite, "recover"), provider: "anthropic", model: MODEL,
    overrides: { adaptiveThinking: true }, runsDir, ...io() });
  if (!result.ran) throw new Error("not run");
  expect(result.run.trials[0]).toMatchObject({ outcome: "regression", requests: 3, accounting: { revision } });
  expect(fake.requests).toHaveLength(3);
  expect(JSON.stringify(fake.requests[2]!.json.messages)).toContain("Correct the failed check.");
  expect(fake.requests[2]!.json.thinking.budget_tokens).toBeGreaterThan(fake.requests[0]!.json.thinking.budget_tokens);
}, 30_000);
