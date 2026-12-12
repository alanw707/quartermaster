import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { compareRuns, CompareError, listRuns, loadRun, recordFigures } from "../src/eval/compare.ts";
import { costWords } from "../src/eval/outcome.ts";
import { readRecord } from "../src/record.ts";
import { EVAL_MODEL, twoRuns, type TwoRuns } from "./eval-fixture.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

/**
 * `qm eval compare` (milestone nine, ticket 08) over two real runs on the
 * fake provider: a baseline where the model gets 2-claims wrong (a false
 * claim) and a candidate where it gets it right, with 3-changes reworded in
 * between. The comparison's figures and links must match the records.
 */

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

let fake: FakeProvider;
let root: string;
let home: string;
let runs: TwoRuns;
let markdown: string;

beforeAll(async () => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-eval-compare-"));
  home = join(root, "home");
  runs = await twoRuns(fake, root, home, join(root, "agents"));
  markdown = compareRuns(runs.baseline, runs.candidate);
}, 120_000);

afterAll(async () => {
  await fake.stop();
  try {
    const sessions = join(home, "sessions");
    checkRecords(existsSync(sessions) ? readdirSync(sessions).filter((f) => f.endsWith(".jsonl")).map((f) => join(sessions, f)) : []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** The table row that starts with `label`, cells trimmed. */
function row(text: string, label: string): string[] {
  const line = text.split("\n").find((l) => l.startsWith(`| ${label} |`));
  if (!line) throw new Error(`no row "${label}" in:\n${text}`);
  return line.split("|").slice(2, -1).map((c) => c.trim());
}

/** The Markdown from `## heading` to the next heading of that level or above. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`${heading}\n`);
  if (start < 0) throw new Error(`no ${heading}`);
  const level = heading.match(/^#+/)![0];
  const rest = text.slice(start + heading.length + 1);
  const next = rest.search(new RegExp(`^#{1,${level.length}} `, "m"));
  return next < 0 ? rest : rest.slice(0, next);
}

test("the runs are what the comparison is about: a false claim in the baseline, completed in the candidate", () => {
  expect(runs.baseline.run.trials.map((t) => t.outcome)).toEqual(["completed", "false-claim", "completed"]);
  expect(runs.candidate.run.trials.map((t) => t.outcome)).toEqual(["completed", "completed", "completed"]);
  expect(runs.baseline.run.tasks[2]!.hash).not.toBe(runs.candidate.run.tasks[2]!.hash);
});

test("the head names both runs: id, label, model, harness and their run.json", () => {
  expect(markdown.split("\n")[0]).toBe("# Evaluation comparison: baseline → candidate");
  expect(row(markdown, "Run")).toEqual([`\`${runs.baseline.run.id}\` (baseline)`, `\`${runs.candidate.run.id}\` (candidate)`]);
  expect(row(markdown, "Model")).toEqual([`anthropic/${EVAL_MODEL}`, `anthropic/${EVAL_MODEL}`]);
  expect(row(markdown, "Harness")[0]).toBe(`${runs.baseline.run.harness.version} (${runs.baseline.run.harness.commit})`);
  expect(row(markdown, "run.json")[1]).toContain(`(<${pathToFileURL(runs.candidate.path).href}>)`);
});

test("the total is over the tasks both runs ran unchanged: completion, each outcome, tokens and cost, with the change", () => {
  const total = section(markdown, "## Total");
  expect(total).toContain("Over the 2 tasks both runs ran unchanged; left out: 1 changed (3-changes).");
  expect(row(total, "Completion rate")).toEqual(["1 of 2 (50%)", "2 of 2 (100%)", "+50 points"]);
  expect(row(total, "False claim")).toEqual(["1", "0", "−1 (−100%)"]);
  for (const other of ["Failed", "Regression", "Timeout", "Error"]) expect(row(total, other)).toEqual(["0", "0", "same"]);
  // 360 tokens a trial, as the fake provider scripted them; per completed task: 720 over 1, and 720 over 2.
  expect(row(total, "Tokens")).toEqual(["720", "720", "same"]);
  expect(row(total, "Tokens per completed task")).toEqual(["720", "360", "−360 (−50%)"]);
  // The cost: the two shared tasks' trials, from the records' figures, in dollars, billed.
  const amount = (run: TwoRuns["baseline"]) => run.run.trials.slice(0, 2).reduce((sum, t) => sum + t.cost[0]!.amount, 0);
  const cost = row(total, "Cost (anthropic, USD)");
  expect(cost.slice(0, 2)).toEqual([costWords({ amount: amount(runs.baseline), unit: "USD" }), costWords({ amount: amount(runs.candidate), unit: "USD" })]);
  expect(row(total, "Cost per completed task (anthropic, USD)")[1]).toBe(costWords({ amount: amount(runs.candidate) / 2, unit: "USD" }));
  expect(row(total, "Median time")[0]).toMatch(/^\d+\.\d s$/);
  // Nothing notional here, and never a sum across billed and notional.
  expect(markdown).not.toContain("notional");
});

test("the total's usage rows match the records: requests, cache reads, tool definitions, calls, arguments, errors and retries", () => {
  const total = section(markdown, "## Total");
  // The two tasks both runs ran unchanged: each run's first two trials.
  const shared = (side: TwoRuns["baseline"]) => side.run.trials.slice(0, 2);
  const sum = (side: TwoRuns["baseline"], of: (t: TwoRuns["baseline"]["run"]["trials"][number]) => number) => shared(side).reduce((n, t) => n + of(t), 0);
  const events = (t: { record?: string }) => readRecord(t.record!, () => {});
  const words = (n: number) => Math.round(n).toLocaleString("en-US");
  const both = (of: (t: TwoRuns["baseline"]["run"]["trials"][number]) => number) => [words(sum(runs.baseline, of)), words(sum(runs.candidate, of))];

  expect(row(total, "Requests").slice(0, 2)).toEqual(both((t) => t.requests));
  expect(row(total, "Requests").slice(0, 2)).toEqual(both((t) => events(t).filter((e) => e.type === "request").length));
  expect(row(total, "Cache read tokens").slice(0, 2)).toEqual(both((t) => t.tokens.cacheRead));
  expect(row(total, "Tool calls").slice(0, 2)).toEqual(both((t) => events(t).filter((e) => e.type === "tool_call").length));
  expect(row(total, "Tool errors").slice(0, 2)).toEqual(both((t) => events(t).filter((e) => e.type === "tool_result" && (e.message as any).isError === true).length));
  expect(row(total, "Requests retried").slice(0, 2)).toEqual(both((t) => events(t).filter((e) => e.type === "request_retry").length));
  const args = (t: { record?: string }) => events(t).filter((e) => e.type === "tool_call").reduce((n, e) => n + JSON.stringify(e.arguments ?? {}).length, 0);
  expect(row(total, "Tool call arguments (characters)")[0]).toStartWith(`${words(sum(runs.baseline, args))} (about `);
  // The definitions every request carried, per session: the same tools in both runs.
  const definitions = JSON.stringify((events(shared(runs.baseline)[0]!).find((e) => e.type === "session_start") as any).tools).length;
  expect(row(total, "Tool definitions per request (characters)")).toEqual([
    `${words(definitions)} (about ${words(Math.ceil(definitions / 4))} tokens)`,
    `${words(definitions)} (about ${words(Math.ceil(definitions / 4))} tokens)`,
    "same",
  ]);
});

test("recordFigures counts a call retried after an error by the tool that acted, a file call by its op", () => {
  const call = (id: string, name: string, args: unknown) => ({ type: "tool_call", toolCallId: id, name, arguments: args });
  const result = (id: string, isError: boolean) => ({ type: "tool_result", message: { toolCallId: id, isError } });
  const events = [
    { type: "session_start", tools: [{ name: "file", description: "d", parameters: {} }] },
    call("1", "file", { op: "edit", path: "a", oldText: "x", newText: "y" }),
    result("1", true),
    call("2", "file", { op: "read", path: "a" }),
    result("2", false),
    call("3", "file", { op: "edit", path: "a", oldText: "z", newText: "y" }),
    result("3", true),
    call("4", "file", { op: "edit", path: "a", oldText: "w", newText: "y" }),
    result("4", false),
    { type: "request_retry" },
  ] as any[];
  expect(recordFigures(events)).toEqual({
    definitionChars: JSON.stringify(events[0].tools).length,
    toolCalls: 4,
    argumentChars: events.filter((e) => e.type === "tool_call").reduce((n, e) => n + JSON.stringify(e.arguments).length, 0),
    toolErrors: 2,
    // The edit after the read is not a retry; the edit right after a failed edit is.
    retriedCalls: 1,
    requestRetries: 1,
  });
});

test("per task: outcomes side by side, the completion change, and a changed task.json says so", () => {
  const perTask = section(markdown, "## Per task");
  expect(row(perTask, "1-fixes")).toEqual(["completed", "completed", "1 of 1 (100%) → 1 of 1 (100%)"]);
  expect(row(perTask, "2-claims")).toEqual(["false claim", "completed", "0 of 1 (0%) → 1 of 1 (100%) (+100 points)"]);
  expect(row(perTask, "3-changes")).toEqual(["completed", "completed", "task changed"]);

  const claims = section(markdown, "### 2-claims");
  expect(row(claims, "Outcomes")).toEqual(["false claim", "completed", ""]);
  expect(row(claims, "Completion rate")).toEqual(["0 of 1 (0%)", "1 of 1 (100%)", "+100 points"]);
  expect(row(claims, "Tokens per completed task")).toEqual(["none completed", "360", ""]);
  expect(claims).toContain("- Baseline #1: **false claim** (the model ended its turn, not verified: answer failed (already failing at start));");

  const changed = section(markdown, "### 3-changes (task changed)");
  expect(changed).toContain(`Task changed: its \`task.json\` differs between the runs (${runs.baseline.run.tasks[2]!.hash.slice(0, 12)} → ${runs.candidate.run.tasks[2]!.hash.slice(0, 12)})`);
  expect(row(changed, "Completion rate")).toEqual(["1 of 1 (100%)", "1 of 1 (100%)", ""]);
});

test("every trial is linked to its session record, and the record is that session's", () => {
  for (const side of [runs.baseline, runs.candidate]) {
    for (const trial of side.run.trials) {
      const href = pathToFileURL(trial.record!).href;
      expect(markdown).toContain(`[${trial.sessionId}](<${href}>)`);
      expect(readRecord(trial.record!, () => {})[0]).toMatchObject({ type: "session_start", sessionId: trial.sessionId });
    }
  }
  // Each trial once on each side: six trial lines.
  expect(markdown.match(/^- (Baseline|Candidate) #1: /gm)).toHaveLength(6);
});

test("a run is named by id, folder or run.json; an unknown one is refused; runs are listed newest first", () => {
  const { baseline } = runs;
  expect(loadRun(baseline.run.id, runs.runsDir).path).toBe(baseline.path);
  expect(loadRun(dirname(baseline.path), runs.runsDir).path).toBe(baseline.path);
  expect(loadRun(baseline.path, runs.runsDir).run.id).toBe(baseline.run.id);
  expect(() => loadRun("20000101-nothing", runs.runsDir)).toThrow(CompareError);
  const listed = listRuns(runs.runsDir);
  expect(listed.runs.map((r) => r.label)).toEqual(["candidate", "baseline"]);
  expect(listed.runs[1]).toMatchObject({ id: baseline.run.id, provider: "anthropic", model: EVAL_MODEL, tasks: 3, trials: 3, outcomes: { completed: 2, "false-claim": 1 } });
});

test("runs of different suites are refused unless --any; then tasks are still matched by task.json", () => {
  const elsewhere = join(root, "elsewhere");
  mkdirSync(elsewhere, { recursive: true });
  const moved = { ...runs.candidate.run, suite: join(root, "another-suite") };
  const path = join(elsewhere, "run.json");
  writeFileSync(path, JSON.stringify(moved));
  expect(() => compareRuns(runs.baseline, loadRun(path))).toThrow(/different suites/);
  const any = compareRuns(runs.baseline, loadRun(path), { any: true });
  expect(any).toContain("> The runs are of different suites");
  expect(row(section(any, "## Per task"), "2-claims")[2]).toBe("0 of 1 (0%) → 1 of 1 (100%) (+100 points)");
});

test("qm eval compare from the command line: by id to stdout, to a file with --out, and refusals", async () => {
  const env = { ...process.env, QM_HOME: home };
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, "run", CLI, "eval", "compare", ...args], { cwd: root, env });
  const out = run(runs.baseline.run.id, runs.candidate.run.id);
  expect(out.exitCode).toBe(0);
  // Each run's record links are the same whatever names the runs; only the run.json row may differ in nothing here.
  expect(out.stdout.toString()).toBe(markdown);

  const file = join(root, "comparison.md");
  const written = run(dirname(runs.baseline.path), runs.candidate.path, "--out", file);
  expect(written.exitCode).toBe(0);
  expect(written.stderr.toString()).toContain(`qm: written ${file}`);
  expect(readFileSync(file, "utf8")).toBe(markdown);

  const one = run(runs.baseline.run.id);
  expect(one.exitCode).toBe(1);
  expect(one.stderr.toString()).toContain("qm eval compare <baseline run> <candidate run>");
  const missing = run(runs.baseline.run.id, "nope");
  expect(missing.exitCode).toBe(1);
  expect(missing.stderr.toString()).toContain('no evaluation run "nope"');
}, 30_000);
