import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { evalCommand } from "../src/eval/cli.ts";
import { compareRuns, loadRun, recordFigures } from "../src/eval/compare.ts";
import type { RunFile } from "../src/eval/run.ts";
import { loadSuite } from "../src/eval/task.ts";
import { readRecord, type SessionEvent } from "../src/record.ts";
import { makeRepo, REVISION, SUITE } from "../evals/token-efficiency/interfaces/make-repo.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords, nextSecond } from "./harness.ts";

/**
 * The tool-interface evaluation (milestone 7B, ticket 05) over the fake provider: the suite in
 * `evals/token-efficiency/interfaces` loads, its repository is made at the pinned revision, and both tasks run in
 * each of the three arms (`--set tools.interface=...`), each to a verified end on the tasks' real checks, the
 * `file` arm through one `file` tool, with a failed edit retried. `qm eval compare` then sets the runs side by
 * side, and its figures are the records'. The real comparison, on a real model, is the developer's.
 */

const MODEL = "claude-sonnet-4-5";
const DEFAULT_NAMES = ["read", "write", "edit", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"];
const FILE_NAMES = ["file", "shell", "grep", "find", "ls", "job", "tasks", "web_search", "delegate"];

let fake: FakeProvider;
let root: string;
let home: string;
let suite: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };

beforeAll(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-interface-eval-"));
  home = join(root, "home");
  process.env.QM_HOME = home;
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  // The suite's tasks, copied with their repository beside them, where each task.json's "../repo" finds it.
  suite = join(root, "suite");
  mkdirSync(suite);
  for (const task of ["1-two-file-bug", "2-rename-config"]) cpSync(join(SUITE, task), join(suite, task), { recursive: true });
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
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("the suite loads: two tasks at the pinned revision, each proved by the project's tests and its own check", () => {
  const tasks = loadSuite(SUITE);
  expect(tasks.map((t) => t.name)).toEqual(["1-two-file-bug", "2-rename-config"]);
  for (const task of tasks) {
    expect(task.repo).toBe(join(SUITE, "repo"));
    expect(task.revision).toBe(REVISION);
    expect(task.setup).toBeUndefined();
    expect(task.checks!.map((c) => [c.name, c.format])).toEqual([["tests", "bun"], ["task", "bun"]]);
    const own = /^bun test \.\/(checks\/[\w-]+\.check\.ts)$/.exec(task.checks![1]!.command)![1]!;
    expect(existsSync(join(SUITE, "project", own))).toBe(true);
  }
});

test("the repository is made with the pinned revision, and again changes nothing", () => {
  expect(makeRepo(join(suite, "repo"))).toBe(REVISION);
  expect(makeRepo(join(suite, "repo"))).toBe(REVISION);
  expect(readdirSync(join(suite, "repo", "tests"))).toEqual(["orders.test.ts"]);
  expect(existsSync(join(suite, "repo", "tsconfig.json"))).toBe(false);
});

type Call = { name: string; input: Record<string, unknown> };

/** The calls that do both tasks, as read, write and edit; in the `file` arm each becomes a `file` call with its op. */
function solution(repo: string): Call[][] {
  const text = (path: string) => readFileSync(join(repo, path), "utf8").replace(/\r\n/g, "\n");
  const replaceAll = (path: string, from: RegExp, to: string) => text(path).replace(from, to);
  return [
    [
      { name: "read", input: { path: "src/cart.ts" } },
      { name: "edit", input: { path: "src/cart.ts", oldText: "acc + item.price,", newText: "acc + item.price * item.qty," } },
      { name: "read", input: { path: "src/discount.ts" } },
      { name: "edit", input: { path: "src/discount.ts", oldText: "price * percent;", newText: "(price * percent) / 100;" } },
    ],
    [
      { name: "read", input: { path: "config.json" } },
      { name: "write", input: { path: "config.json", content: replaceAll("config.json", /"timeout"/, '"timeoutSeconds"') } },
      { name: "read", input: { path: "src/config.ts" } },
      { name: "write", input: { path: "src/config.ts", content: replaceAll("src/config.ts", /\btimeout\b/g, "timeoutSeconds") } },
      { name: "read", input: { path: "src/client.ts" } },
      { name: "write", input: { path: "src/client.ts", content: replaceAll("src/client.ts", /\btimeout\b/g, "timeoutSeconds") } },
    ],
  ];
}

const asFile = (call: Call): Call => ({ name: "file", input: { op: call.name, ...call.input } });

/** Script one run: each task's calls, then a closing reply; each request reports usage with cache reads. */
function scriptRun(arm: string, tasks: Call[][]) {
  for (const [t, calls] of tasks.entries()) {
    fake.script(
      ...calls.map((call, i) => ({ chunks: [], toolUse: { id: `${arm}_${t}_${i}`, ...call }, usage: { input: 200 + i * 40, output: 30, cacheRead: 1000 + i * 100, cacheWrite: i === 0 ? 1500 : 0 } })),
      { chunks: ["Done; the tests pass."], usage: { input: 300, output: 10, cacheRead: 2000 } },
    );
  }
}

const tools = (body: any): string[] => (body?.tools ?? []).map((tool: { name: string }) => tool.name);

/** The table row that starts with `label`, cells trimmed. */
function row(text: string, label: string): string[] {
  const line = text.split("\n").find((l) => l.startsWith(`| ${label} |`));
  if (!line) throw new Error(`no row "${label}" in:\n${text}`);
  return line.split("|").slice(2, -1).map((c) => c.trim());
}

test("both tasks in each arm, verified; each run says its arm; the comparisons' figures are the records'", async () => {
  const repo = join(suite, "repo");
  const plan = solution(repo);
  const runs: Record<string, { path: string; run: RunFile }> = {};
  const ask = async () => "n";

  for (const arm of ["default", "short", "file"]) {
    let tasks = plan;
    if (arm === "file") {
      // Through the one tool, with an edit that misses first and is made again: an error and a retry to count.
      const [first, second] = plan.map((calls) => calls.map(asFile));
      const miss = { name: "file", input: { op: "edit", path: "src/cart.ts", oldText: "acc + item.cost,", newText: "acc + item.cost * item.qty," } };
      tasks = [[first![0]!, miss, ...first!.slice(1)], second!];
    }
    scriptRun(arm, tasks);
    const sent = fake.requests.length;
    const said: string[] = [];
    if (Object.keys(runs).length > 0) await nextSecond(); // run ids carry the start second
    const args = ["run", suite, "--model", `anthropic/${MODEL}`, "--label", arm, ...(arm === "default" ? [] : ["--set", `tools.interface=${arm}`])];
    expect(await evalCommand(args, { say: (line) => said.push(line), ask })).toBe(0);
    const path = said.find((l) => l.startsWith("qm: written "))!.slice("qm: written ".length);
    runs[arm] = { path, run: JSON.parse(readFileSync(path, "utf8")) as RunFile };
    expect(tools(fake.requests[sent]!.json)).toEqual(arm === "file" ? FILE_NAMES : DEFAULT_NAMES);
  }

  const descriptions = (arm: string) => {
    const start = readRecord(runs[arm]!.run.trials[0]!.record!, () => {}).find((e) => e.type === "session_start") as any;
    return start.tools;
  };
  for (const [arm, { run }] of Object.entries(runs)) {
    expect(run.trials.map((t) => [t.task, t.outcome, t.verified])).toEqual([
      ["1-two-file-bug", "completed", true],
      ["2-rename-config", "completed", true],
    ]);
    for (const trial of run.trials) {
      expect(trial.checks!.map((c) => [c.name, c.outcome, c.baseline])).toEqual([["tests", "pass", "pass"], ["task", "pass", "fail"]]);
      expect(trial.settings!.tools.interface).toBe(arm as "default" | "short" | "file");
    }
    expect(run.trials.map((t) => t.filesChanged)).toEqual([2, 3]);
    expect(run.settings.overrides).toEqual(arm === "default" ? undefined : { "tools.interface": arm });
    // The changes were made by the handlers the calls reached: `file` calls by `edit` and `write`.
    const changedBy = run.trials.flatMap((t) => readRecord(t.record!, () => {}).filter((e) => e.type === "file_changed").map((e) => e.by));
    expect(changedBy).toEqual(["edit", "edit", "write", "write", "write"]);
  }
  expect(JSON.stringify(descriptions("short")).length).toBeLessThan(JSON.stringify(descriptions("default")).length);
  expect(JSON.stringify(descriptions("file")).length).toBeLessThan(JSON.stringify(descriptions("default")).length);

  // The comparisons: every usage figure is the records' own.
  const events = (run: RunFile): SessionEvent[][] => run.trials.map((t) => readRecord(t.record!, () => {}));
  const words = (n: number) => Math.round(n).toLocaleString("en-US");
  for (const arm of ["short", "file"]) {
    const markdown = compareRuns(loadRun(runs.default!.path), loadRun(runs[arm]!.path));
    expect(markdown).toContain(`# Evaluation comparison: default → ${arm}`);
    expect(markdown).toContain(`| Settings set | none | tools.interface="${arm}" |`);
    expect(markdown).toContain("Over the 2 tasks both runs ran unchanged.");
    const total = markdown.slice(markdown.indexOf("## Total"), markdown.indexOf("## Per task"));
    for (const [side, run] of [[0, runs.default!.run], [1, runs[arm]!.run]] as const) {
      const figures = events(run).map(recordFigures);
      const sum = (key: keyof ReturnType<typeof recordFigures>) => figures.reduce((n, f) => n + f[key], 0);
      const recorded = events(run).flat();
      expect(row(total, "Completion rate")[side]).toBe("2 of 2 (100%)");
      expect(row(total, "Requests")[side]).toBe(words(recorded.filter((e) => e.type === "request").length));
      const usage = recorded.filter((e) => e.type === "turn_usage").map((e) => e.tokens as { input: number; output: number; cacheRead: number; cacheWrite: number });
      const tokens = usage.reduce((n, t) => n + t.input + t.output + t.cacheRead + t.cacheWrite, 0);
      const cacheRead = usage.reduce((n, t) => n + t.cacheRead, 0);
      const prompt = usage.reduce((n, t) => n + t.input + t.cacheRead + t.cacheWrite, 0);
      expect(row(total, "Tokens")[side]).toBe(words(tokens));
      expect(row(total, "Cache read tokens")[side]).toBe(words(cacheRead));
      expect(row(total, "Prompt tokens read from cache")[side]).toBe(`${((cacheRead / prompt) * 100).toFixed(0)}%`);
      const definitions = JSON.stringify((recorded.find((e) => e.type === "session_start") as any).tools).length;
      expect(row(total, "Tool definitions per request (characters)")[side]).toBe(`${words(definitions)} (about ${words(Math.ceil(definitions / 4))} tokens)`);
      expect(row(total, "Tool calls")[side]).toBe(words(recorded.filter((e) => e.type === "tool_call").length));
      expect(row(total, "Tool calls")[side]).toBe(words(sum("toolCalls")));
      expect(row(total, "Tool errors")[side]).toBe(words(recorded.filter((e) => e.type === "tool_result" && (e.message as any).isError === true).length));
      expect(row(total, "Tool calls retried after an error")[side]).toBe(words(sum("retriedCalls")));
      expect(row(total, "Requests retried")[side]).toBe("0");
    }
    // The file arm's one failed edit, made again right after.
    expect(row(total, "Tool errors")).toEqual(arm === "file" ? ["0", "1", "+1"] : ["0", "0", "same"]);
    expect(row(total, "Tool calls retried after an error")).toEqual(arm === "file" ? ["0", "1", "+1"] : ["0", "0", "same"]);
  }
}, 300_000);
