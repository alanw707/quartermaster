import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHANGES } from "../src/eval/changes.ts";
import { evalCommand, EvalUsageError } from "../src/eval/cli.ts";
import { loadRun, type LoadedRun } from "../src/eval/compare.ts";
import { costWords } from "../src/eval/outcome.ts";
import { FileOutputStore } from "../src/context/output-store.ts";
import { estimateSession, estimateChanges, evidenceIn, type ChangeEstimate } from "../src/eval/replay-estimates.ts";
import { buildReport, ReportError } from "../src/eval/report.ts";
import { loadSuite } from "../src/eval/task.ts";
import { readRecord } from "../src/record.ts";
import { makeRepo, REVISIONS, SUITE } from "../evals/token-efficiency/tasks/make-repo.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";
import { copySuite, fakeRun } from "./token-efficiency-fixture.ts";

/**
 * The token-efficiency suite and its report (milestone 7B, ticket 06), over the fake provider: the four tasks load
 * and their repository is made at the pinned revisions; a baseline run and the summarisers' and masking's runs end
 * verified on the tasks' real checks; the replay estimates over the baseline's records verify and agree with
 * `qm replay`; and the report's figures are the run files'. The scripted model does the same in every run, so the
 * figures prove the plumbing only: the real runs, on a real model, are the developer's.
 */

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const SUMMARISERS = CHANGES.find((c) => c.id === "summarisers")!;
const MASKING = CHANGES.find((c) => c.id === "masking")!;

let fake: FakeProvider;
let root: string;
let home: string;
let suite: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };
let baseline: LoadedRun;
let summarised: LoadedRun;
let masked: LoadedRun;
let estimates: ChangeEstimate[];

beforeAll(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-te-eval-"));
  home = join(root, "home");
  process.env.QM_HOME = home;
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  suite = copySuite(root);
});

afterAll(async () => {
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
    await Bun.sleep(200);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("the suite loads: four tasks of the ticket's four kinds, each at a pinned revision, each proved by tsc, the tests and its own check", () => {
  const tasks = loadSuite(SUITE);
  expect(tasks.map((t) => t.name)).toEqual(["1-noisy-tests", "2-repeated-reads", "3-edits", "4-long-conversation"]);
  expect(tasks.map((t) => t.revision)).toEqual([REVISIONS.noisy, REVISIONS["long-file"], REVISIONS.base, REVISIONS.base]);
  for (const task of tasks) {
    expect(task.repo).toBe(join(SUITE, "repo"));
    expect(task.setup).toBe("bun install --frozen-lockfile");
    expect(task.checks!.map((c) => [c.name, c.format])).toEqual([
      ["typecheck", "none"],
      ["tests", "bun"],
      ["task", "bun"],
    ]);
    const own = /^bun test \.\/(checks\/[\w-]+\.check\.ts)$/.exec(task.checks![2]!.command)![1]!;
    expect(existsSync(join(SUITE, "project", "base", own))).toBe(true);
  }
  // The repository, made again, has the same commits.
  expect(makeRepo(join(suite, "repo"))).toEqual({ ...REVISIONS });
  expect(readdirSync(join(suite, "repo", "tests")).sort()).toEqual(["documents.test.ts", "stats.test.ts", "text.test.ts", "units.test.ts"]);
});

test("a baseline, the summarisers' and masking's runs: every trial verified, each run.json saying what was set", async () => {
  const runs = [
    await fakeRun(fake, suite, "baseline"),
    await fakeRun(fake, suite, "summarisers", SUMMARISERS.set as never),
    await fakeRun(fake, suite, "masking", MASKING.set as never),
  ];
  for (const r of runs) {
    expect(r.run.trials.map((t) => [t.task, t.outcome])).toEqual([
      ["1-noisy-tests", "completed"],
      ["2-repeated-reads", "completed"],
      ["3-edits", "completed"],
      ["4-long-conversation", "completed"],
    ]);
    // The task's own check failed at the revision and passes now.
    for (const t of r.run.trials) expect(t.checks!.find((c) => c.name === "task")).toMatchObject({ outcome: "pass", baseline: "fail" });
  }
  [baseline, summarised, masked] = runs.map((r) => loadRun(r.path)) as [LoadedRun, LoadedRun, LoadedRun];
  expect(baseline!.run.settings.overrides).toBeUndefined();
  expect(summarised!.run.settings.overrides).toEqual(SUMMARISERS.set as never);
  expect(summarised!.run.trials[0]!.settings!.summarisers).toEqual(["bun-test", "tsc", "collapse"]);
  expect(masked!.run.trials[3]!.settings!.masking).toEqual({ on: true, contextShare: 0.3, keep: 4 });
  // The noisy run's first `bun test` reached the model summarised, its failures named; the baseline's did not.
  const firstShell = (run: LoadedRun) => {
    const events = readRecord(run.run.trials[0]!.record!, () => {});
    const result = events.find((e) => e.type === "tool_result" && (e.message as { toolName?: string }).toolName === "shell")!;
    return (result.message as { content: { text: string }[] }).content[0]!.text;
  };
  expect(firstShell(summarised!)).toContain('(fail) slugify("  Hello, World!  ") is "hello-world"');
  expect(firstShell(summarised!).length).toBeLessThan(firstShell(baseline!).length);
  // Masking masked in the long conversation, live.
  const longMasked = readRecord(masked!.run.trials[3]!.record!, () => {}).filter((e) => e.type === "context_masked");
  expect(longMasked.length).toBeGreaterThan(0);
}, 600_000);

test("the replay estimates over the baseline's records: verified, the summarisers' evidence kept, masking's batches, and the figures qm replay prints", async () => {
  estimates = estimateChanges(baseline.run);
  expect(estimates.map((e) => e.change)).toEqual(["summarisers", "masking", "history-summary"]);
  for (const e of estimates) {
    expect(e.trials).toHaveLength(4);
    expect(e.skipped).toEqual([]);
    expect(e.verified).toBe(true);
    expect(e.lost).toBe(0);
    expect(e.total.tokens).toBeLessThan(e.total.recordedTokens);
    expect(e.total.recordedTokens).toBe(e.trials.reduce((s, t) => s + t.recordedTokens, 0));
  }
  const [summ, mask, summary] = estimates as [ChangeEstimate, ChangeEstimate, ChangeEstimate];
  expect(summary.trials.find((t) => t.task === "4-long-conversation")!.summaries!.batches).toBeGreaterThan(0);
  expect(mask.trials.find((t) => t.task === "4-long-conversation")!.masking).toMatchObject({ limit: 20_000 });
  expect(mask.trials.find((t) => t.task === "4-long-conversation")!.masking!.batches).toBeGreaterThan(0);

  // `qm replay <session> --on bun-test --on tsc --on collapse` prints the same figures, in its own words.
  const words = (n: number) => (n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k` : `${(n / 1_000_000).toFixed(1)}M`);
  for (const trial of summ.trials) {
    const run = Bun.spawnSync(["bun", CLI, "replay", trial.sessionId, "--on", "bun-test", "--on", "tsc", "--on", "collapse"], {
      env: { ...process.env, QM_HOME: home },
      stdout: "pipe",
      stderr: "pipe",
    });
    const out = run.stdout.toString();
    expect(run.exitCode).toBe(0);
    expect(out).toContain(`≈ ${words(trial.recordedTokens)} tokens sent in all`);
    expect(out).toContain("replayed rules (slice, bun-test, tsc, collapse, outline, preview)");
    expect(out).toContain(`): ≈ ${words(trial.tokens)} tokens,`);
    expect(out).toContain("Verified:");
  }
}, 120_000);

test("evidence: failing tests and compiler errors, found in a result's text", () => {
  expect(evidenceIn("(pass) a\n(fail) b > c [0.31ms]\nsrc/a.ts(2,14): error TS2322: Type 'string' is not assignable to type 'number'.\n")).toEqual([
    'failing test "b > c"',
    "TS2322: Type 'string' is not assignable to type 'number'.",
  ]);
});

test("the report: its figures are the run files', a decision per change, the pending rows and the next step's commands", () => {
  const markdown = buildReport({ baseline, runs: [summarised, masked], estimates, minTrials: 1, generatedAt: "2026-12-12T00:00:00.000Z" });
  expect(markdown).toContain("> **None of these runs was paid for");
  expect(markdown).toContain("## Decisions");
  // Per change: the pass rate, tokens and the cost per verified task, from run.json.
  for (const [loaded, title] of [[summarised, "Summarisers (bun-test, tsc, collapse)"], [masked, "Masking old tool outputs (ADR-0020)"]] as const) {
    const at = markdown.indexOf(`\n## ${title}`);
    const section = markdown.slice(at, markdown.indexOf("\n## ", at + 4));
    const tokens = (run: LoadedRun) => run.run.totals.tokens.input + run.run.totals.tokens.output + run.run.totals.tokens.cacheRead + run.run.totals.tokens.cacheWrite;
    expect(section).toContain("| Pass rate (verified) | 4 of 4 (100%) | 4 of 4 (100%) |");
    expect(section).toContain(`| Tokens | ${tokens(baseline).toLocaleString("en-US")} | ${tokens(loaded).toLocaleString("en-US")} |`);
    const per = (run: LoadedRun) => costWords({ amount: run.run.totals.cost[0]!.amount / 4, unit: run.run.totals.cost[0]!.unit });
    expect(section).toContain(`| Cost per verified task | ${per(baseline)} | ${per(loaded)} |`);
    expect(section).toContain("| Permission level (sessions) | yolo | yolo |");
  }
  // The estimate's figures, from the estimate.
  const summ = estimates[0]!;
  expect(markdown).toContain(`≈ ${summ.total.recordedTokens.toLocaleString("en-US")} tokens sent, ≈ ${summ.total.tokens.toLocaleString("en-US")} with the change`);
  // Even a lower threshold cannot turn scripted results into live evidence.
  expect(markdown).toMatch(/\| Summarisers \(bun-test, tsc, collapse\) \|[^\n]*\| \*\*not enough evidence\*\* \|/);
  expect(markdown).toContain("a local run cannot establish live model performance");
  expect(markdown).toContain("History summaries");
  expect(markdown).toMatch(/\| Tool outputs summarised \| 0 \| [1-9]/);
  expect(markdown).toMatch(/\| Masking batches \| 0 \| [1-9]/);
  expect(markdown).toMatch(/\| The result\\_search tool \|[^\n]*\| not yet \|[^\n]*\| \*\*not enough evidence\*\* \|/);
  expect(markdown).toMatch(/\| Tool interface: short \|[^\n]*\| not yet \|/);
  expect(markdown).toMatch(/\| Handoffs \(compaction by a new session\) \|[^\n]*\| not measurable by this runner \|/);
  expect(markdown).toContain("qm eval run");
  expect(markdown).toContain(`--label summarisers --set 'summarisers=["bun-test","tsc","collapse"]'`);
  // The side-by-side is qm eval compare's, its headings put under the change's.
  expect(markdown).toContain("#### Total");
  // On the default three trials per task, one trial is not enough.
  const strict = buildReport({ baseline, runs: [summarised], estimates });
  expect(strict).toMatch(/\| Summarisers \(bun-test, tsc, collapse\) \|[^\n]*\| \*\*not enough evidence\*\* \|/);
  expect(strict).toContain("1 trial(s) of some task; a decision needs 3 per task on each side");
  // A baseline must set nothing, and one run per change.
  expect(() => buildReport({ baseline: summarised })).toThrow(ReportError);
  expect(() => buildReport({ baseline, runs: [summarised, summarised] })).toThrow("two runs of summarisers");
});

test("qm eval report and qm eval estimate-changes from the command line", async () => {
  const io = { say: () => {}, ask: async () => "n" };
  const out = join(root, "report.md");
  expect(await evalCommand(["report", baseline.path, summarised.path, masked.path, "--estimate", "--min-trials", "1", "--out", out], io)).toBe(0);
  const text = readFileSync(out, "utf8");
  expect(text).toContain("# Token efficiency: before and after");
  expect(text).toContain("### Replay estimate");
  let table = "";
  expect(await evalCommand(["estimate-changes", baseline.path], { ...io, write: (t) => (table = t) })).toBe(0);
  for (const e of estimates) expect(table).toContain(`| ${e.change} | \`${e.flags}\` | 4 | ${e.total.recordedTokens} | ${e.total.tokens} |`);
  await expect(evalCommand(["estimate-changes", baseline.path, "--change", "result-search"], io)).rejects.toBeInstanceOf(EvalUsageError);
  await expect(evalCommand(["report", summarised.path], io)).rejects.toBeInstanceOf(EvalUsageError);
  await expect(evalCommand(["report", baseline.path, "--min-trials", "0"], io)).rejects.toBeInstanceOf(EvalUsageError);
});

test("missing prices, unread records and incomplete runs cannot approve a change", () => {
  const base = structuredClone(baseline);
  const change = structuredClone(summarised);
  // Simulate the remote-run metadata to test the other gates independently.
  base.run.paid = change.run.paid = true;
  base.run.harness.commit = change.run.harness.commit = "1234abc";
  const report = (candidate: LoadedRun) => buildReport({ baseline: base, runs: [candidate], estimates, minTrials: 1 });
  expect(report(change)).toContain("**adopt**");
  const missing = structuredClone(change);
  missing.run.trials[0]!.cost = [];
  expect(report(missing)).toContain("missing or invalid trial cost");
  expect(report(missing)).not.toContain("**adopt**");
  const unread = structuredClone(change);
  delete unread.run.trials[0]!.record;
  expect(report(unread)).toContain("incomplete permission records");
  expect(report(unread)).not.toContain("**adopt**");
  expect(estimateChanges(unread.run).every(e => !e.verified)).toBe(true);
  const partial = structuredClone(change);
  delete partial.run.endedAt;
  expect(report(partial)).not.toContain("**adopt**");
  base.run.harness.commit = change.run.harness.commit = "unknown";
  expect(report(change)).not.toContain("**adopt**");
});

test("a missing stored output cannot count as verified replay evidence", () => {
  const events = readRecord(baseline.run.trials[0]!.record!, () => {});
  const empty = new FileOutputStore(join(root, "empty.outputs"));
  const result = estimateSession(events, empty, SUMMARISERS.replay!);
  expect(result.verified).toBe(false);
  expect(result.problems.join(" ")).toContain("stored output missing or damaged");
});

test("small notional differences remain visible across the one-cent boundary", () => {
  const base = structuredClone(baseline);
  const change = structuredClone(summarised);
  for (const run of [base, change]) {
    for (const trial of run.run.trials) {
      trial.cost[0]!.notional = true;
      trial.cost[0]!.amount = run === base ? 0.009938 : 0.010393;
    }
  }
  expect(buildReport({ baseline: base, runs: [change], estimates })).toContain("0.009938 USD (notional) → 0.010393 USD (notional)");
});
