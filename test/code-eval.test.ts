import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { evalCommand, EvalUsageError } from "../src/eval/cli.ts";
import { parseOverride, runEvaluation, type RunFile } from "../src/eval/run.ts";
import { loadSuite } from "../src/eval/task.ts";
import { readRecord } from "../src/record.ts";
import { makeRepo, REVISIONS, SUITE } from "../evals/code-intelligence/make-repo.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

/**
 * The code-intelligence evaluation (milestone eleven, ticket 05) over the fake provider: the suite in
 * `evals/code-intelligence` loads, its repository is made with the pinned revisions, and its rename task runs
 * "with" the code tools (the model calls `rename`) and "without" them (`--set code.enabled=false`: the model
 * edits each line), each to a verified end on the task's real checks (`tsc`, `bun test`), and the comparison
 * of the two runs renders. The real comparison, on a real model, is the manual check.
 */

const MODEL = "claude-sonnet-4-5";
const CODE = ["definition", "references", "diagnostics", "rename"];

let fake: FakeProvider;
let root: string;
let home: string;
let suite: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };

beforeAll(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-code-eval-"));
  home = join(root, "home");
  process.env.QM_HOME = home;
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  // The rename task, copied with its repository beside it, where its task.json's "../repo" finds it.
  suite = join(root, "suite");
  mkdirSync(suite);
  cpSync(join(SUITE, "1-rename"), join(suite, "1-rename"), { recursive: true });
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

const toolNames = (body: any): string[] => (body?.tools ?? []).map((tool: { name: string }) => tool.name);

test("the suite loads: four cross-file tasks, each at a pinned revision, each proved by tsc, the tests and its own check", () => {
  const tasks = loadSuite(SUITE);
  expect(tasks.map((t) => t.name)).toEqual(["1-rename", "2-signature", "3-unused-exports", "4-type-error"]);
  expect(tasks.map((t) => t.revision)).toEqual([REVISIONS.base, REVISIONS.signature, REVISIONS.base, REVISIONS["type-error"]]);
  for (const task of tasks) {
    expect(task.repo).toBe(join(SUITE, "repo"));
    expect(task.setup).toBe("bun install --frozen-lockfile");
    expect(task.prompt.length).toBeGreaterThan(50);
    expect(task.checks!.map((c) => [c.name, c.format])).toEqual([
      ["typecheck", "none"],
      ["tests", "bun"],
      ["task", "bun"],
    ]);
    const own = /^bun test \.\/(checks\/[\w-]+\.check\.ts)$/.exec(task.checks![2]!.command)![1]!;
    expect(existsSync(join(SUITE, "project", "base", own))).toBe(true);
  }
});

test("the repository is made with the pinned revisions, on any machine, and again changes nothing", () => {
  const made = makeRepo(join(suite, "repo"));
  expect(made).toEqual({ ...REVISIONS });
  expect(makeRepo(join(suite, "repo"))).toEqual({ ...REVISIONS });
  // The project's tests are named for bun in the repository.
  expect(readdirSync(join(suite, "repo", "tests")).sort()).toEqual(["cart.test.ts", "documents.test.ts", "report.test.ts"]);
});

test("--set takes a setting and a value it accepts, and refuses the rest", () => {
  expect(parseOverride("code.enabled=false")).toEqual({ key: "code.enabled", value: false });
  expect(parseOverride("shell=bash")).toEqual({ key: "shell", value: "bash" });
  expect(() => parseOverride("code.enabled")).toThrow("--set takes key=value");
  expect(() => parseOverride("code.on=false")).toThrow('"code.on" is not a setting');
  expect(() => parseOverride("code.enabled=maybe")).toThrow('"code.enabled" cannot be "maybe": it is not true or false');
});

test("the rename task with the code tools and without them: both verified, each run.json saying which, and the comparison renders", async () => {
  const say = () => {};
  const ask = async () => "n";

  // With: the model calls `rename` once.
  fake.script(
    { chunks: [], toolUse: { id: "with_1", name: "rename", input: { path: "src/money.ts", symbol: "formatPrice", newName: "formatMoney" } }, usage: { input: 300, output: 30 } },
    { chunks: ["Renamed formatPrice to formatMoney."], usage: { input: 400, output: 10 } },
  );
  const sent = fake.requests.length;
  const withRun = await runEvaluation({ suite, provider: "anthropic", model: MODEL, label: "with", say, ask });
  if (!withRun.ran) throw new Error(withRun.reason);
  expect(toolNames(fake.requests[sent]!.json)).toEqual(expect.arrayContaining(CODE));

  // Without, through the command line: the model reads each file that names formatPrice and edits each such line.
  const repo = join(suite, "repo");
  const calls: { name: string; input: Record<string, string> }[] = [];
  for (const file of ["money.ts", "cart.ts", "invoice.ts", "receipt.ts"]) {
    calls.push({ name: "read", input: { path: `src/${file}` } });
    for (const line of readFileSync(join(repo, "src", file), "utf8").split(/\r?\n/)) {
      if (/\bformatPrice\b/.test(line)) calls.push({ name: "edit", input: { path: `src/${file}`, oldText: line, newText: line.replace(/\bformatPrice\b/g, "formatMoney") } });
    }
  }
  expect(calls.filter((c) => c.name === "edit")).toHaveLength(11);
  fake.script(
    ...calls.map((call, i) => ({ chunks: [], toolUse: { id: `without_${i}`, ...call }, usage: { input: 300 + i * 50, output: 30 } })),
    { chunks: ["Renamed formatPrice to formatMoney in four files."], usage: { input: 900, output: 10 } },
  );
  const without = fake.requests.length;
  const said: string[] = [];
  await Bun.sleep(1100); // run ids carry the start second
  const code = await evalCommand(["run", suite, "--model", `anthropic/${MODEL}`, "--set", "code.enabled=false", "--label", "without"], { say: (l) => said.push(l), ask });
  expect(code).toBe(0);
  expect(toolNames(fake.requests[without]!.json).filter((name) => CODE.includes(name))).toEqual([]);
  const withoutPath = said.find((l) => l.startsWith("qm: written "))!.slice("qm: written ".length);

  const runs = [JSON.parse(readFileSync(withRun.path, "utf8")) as RunFile, JSON.parse(readFileSync(withoutPath, "utf8")) as RunFile];
  for (const run of runs) {
    expect(run.trials).toHaveLength(1);
    expect(run.trials[0]).toMatchObject({ task: "1-rename", outcome: "completed", verified: true, filesChanged: 4 });
    expect(run.trials[0]!.checks!.map((c) => [c.name, c.outcome, c.baseline])).toEqual([
      ["typecheck", "pass", "pass"],
      ["tests", "pass", "pass"],
      ["task", "pass", "fail"],
    ]);
  }
  // Each run.json says how it ran: the override at the run's level, the setting in the trial's session settings.
  expect(runs[0]!.settings.overrides).toBeUndefined();
  expect(runs[0]!.trials[0]!.settings!.code).toEqual({ enabled: true });
  expect(runs[1]!.settings.overrides).toEqual({ "code.enabled": false });
  expect(runs[1]!.trials[0]!.settings!.code).toEqual({ enabled: false });
  // The with-run's files were changed by the one rename; the without-run's by edits.
  const changedBy = (run: RunFile) => readRecord(run.trials[0]!.record!, () => {}).filter((e) => e.type === "file_changed").map((e) => e.by);
  expect(new Set(changedBy(runs[0]!))).toEqual(new Set(["rename"]));
  expect(new Set(changedBy(runs[1]!))).toEqual(new Set(["edit"]));

  // A wrong override stops the command before anything runs.
  await expect(evalCommand(["run", suite, "--model", `anthropic/${MODEL}`, "--set", "code.enabled=yes"], { say, ask })).rejects.toBeInstanceOf(EvalUsageError);

  let markdown = "";
  expect(await evalCommand(["compare", withRun.path, withoutPath], { say, ask, write: (text) => (markdown = text) })).toBe(0);
  expect(markdown).toContain("# Evaluation comparison: with → without");
  expect(markdown).toContain("| Settings set | none | code.enabled=false |");
  expect(markdown).toContain("### 1-rename");
  expect(markdown).toContain("Over the 1 task both runs ran unchanged.");
}, 300_000);
