import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { evalCommand } from "../src/eval/cli.ts";
import type { RunFile } from "../src/eval/run.ts";
import { loadSuite } from "../src/eval/task.ts";
import { readRecord, type SessionEvent } from "../src/record.ts";
import { makeRepo, REVISIONS, SUITE } from "../evals/token-efficiency/history/make-repo.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

/**
 * The history-strategy evaluation (milestone 7B, ticket 05) over the fake provider: the suite in
 * `evals/token-efficiency/history` loads, its repository is made with the pinned revisions, and its first task runs
 * under each of the four arms the README gives (full history, result references, Handoffs, summary), each through
 * `qm eval run ... --set ... --label ...`, to a verified end on the task's real checks. The arms differ where they
 * should: the references arm records masking batches, the summary arm history summaries, and the full-history arm
 * neither; every record passes the rebuild check. The real comparison, on a real model, is for the developer.
 */

const MODEL = "claude-sonnet-4-5";

let fake: FakeProvider;
let root: string;
let home: string;
let suite: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };

beforeAll(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-history-eval-"));
  home = join(root, "home");
  process.env.QM_HOME = home;
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  suite = join(root, "suite");
  mkdirSync(suite);
  cpSync(join(SUITE, "1-exports"), join(suite, "1-exports"), { recursive: true });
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

/** The four arms, as the README gives them: the `--set`s and the label. */
const ARMS: Record<string, string[]> = {
  full: ["--set", "handoff.contextShare=null", "--set", "masking.on=false", "--set", "history.summarise=false"],
  references: ["--set", "masking.on=true", "--set", "masking.contextShare=0.05", "--set", "masking.keep=4"],
  handoffs: [],
  summary: ["--set", "history.summarise=true", "--set", "history.contextShare=0.05", "--set", "history.keep=8"],
};

test("the suite loads: three long tasks at pinned revisions, each proved by the project's tests and, but the last, its own check", () => {
  const tasks = loadSuite(SUITE);
  expect(tasks.map((t) => t.name)).toEqual(["1-exports", "2-rename-field", "3-fix-zones"]);
  expect(tasks.map((t) => t.revision)).toEqual([REVISIONS.base, REVISIONS.base, REVISIONS.bugs]);
  for (const task of tasks) {
    expect(task.repo).toBe(join(SUITE, "repo"));
    expect(task.checks![0]).toMatchObject({ name: "tests", command: "bun test", format: "bun" });
  }
  // The README's lines are the arms run here.
  const readme = readFileSync(join(SUITE, "README.md"), "utf8");
  for (const [label, sets] of Object.entries(ARMS)) {
    expect(readme).toContain(`qm eval run evals/token-efficiency/history ${[...sets, "--label", label].join(" ")}`.replace(/ {2,}/g, " "));
  }
});

test("the repository is made with the pinned revisions, and again changes nothing", () => {
  expect(makeRepo(join(suite, "repo"))).toEqual({ ...REVISIONS });
  expect(makeRepo(join(suite, "repo"))).toEqual({ ...REVISIONS });
  expect(readdirSync(join(suite, "repo", "tests"))).toEqual(["zones.test.ts"]);
});

test("the exports task under each arm: verified, the run.json saying how it ran, and the arms differing where they should", async () => {
  const repo = join(suite, "repo");
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
  const sources = files(join(repo, "src")).map((f) => relative(repo, f).split("\\").join("/")).sort();
  expect(sources).toHaveLength(12);
  const exportsDoc = sources
    .flatMap((path) => [...readFileSync(join(repo, path), "utf8").matchAll(/^export function (\w+)/gm)].map(([, name]) => `- ${path}: ${name}: what it does`))
    .join("\n");

  const runs: Record<string, { run: RunFile; events: SessionEvent[] }> = {};
  for (const [label, sets] of Object.entries(ARMS)) {
    // The model reads every file, one request each, then writes the list.
    fake.script(
      ...sources.map((path, i) => ({ chunks: [`Reading ${path}.`], toolUse: { id: `${label}_${i}`, name: "read", input: { path } }, usage: { input: 2000 + i * 3000, output: 20 } })),
      { chunks: [], toolUse: { id: `${label}_write`, name: "write", input: { path: "docs/EXPORTS.md", content: exportsDoc + "\n" } }, usage: { input: 40_000, output: 900 } },
      { chunks: ["Wrote docs/EXPORTS.md."], usage: { input: 40_000, output: 10 } },
    );
    const said: string[] = [];
    await Bun.sleep(1100); // run ids carry the start second
    const code = await evalCommand(["run", suite, "--model", `anthropic/${MODEL}`, ...sets, "--label", label], { say: (l) => said.push(l), ask: async () => "n" });
    expect(code).toBe(0);
    const path = said.find((l) => l.startsWith("qm: written "))!.slice("qm: written ".length);
    const run = JSON.parse(readFileSync(path, "utf8")) as RunFile;
    expect(run.label).toBe(label);
    expect(run.trials[0]).toMatchObject({ task: "1-exports", outcome: "completed", verified: true, filesChanged: 1 });
    runs[label] = { run, events: readRecord(run.trials[0]!.record!, () => {}) };
  }

  // Each run.json says which arm it was: the overrides, and the settings its session had.
  expect(runs.full!.run.settings.overrides).toEqual({ "handoff.contextShare": null, "masking.on": false, "history.summarise": false });
  expect(runs.handoffs!.run.settings.overrides).toBeUndefined();
  expect(runs.summary!.run.trials[0]!.settings!.history).toEqual({ summarise: true, contextShare: 0.05, keep: 8 });
  expect(runs.references!.run.trials[0]!.settings!.masking).toEqual({ on: true, contextShare: 0.05, keep: 4 });

  const count = (label: string, type: string) => runs[label]!.events.filter((e) => e.type === type).length;
  expect([count("full", "context_masked"), count("full", "history_summarised")]).toEqual([0, 0]);
  expect([count("handoffs", "context_masked"), count("handoffs", "history_summarised")]).toEqual([0, 0]);
  expect(count("references", "context_masked")).toBeGreaterThan(0);
  expect(count("summary", "history_summarised")).toBeGreaterThan(0);
  // What the requests sent in all: less with references or a summary than with the full history.
  const bytes = (label: string) => runs[label]!.events.filter((e) => e.type === "request").reduce((sum, e) => sum + Number(e.byteLength), 0);
  expect(bytes("references")).toBeLessThan(bytes("full"));
  expect(bytes("summary")).toBeLessThan(bytes("full"));
  // A Handoff comes only at a turn's end, and an evaluation task is one turn: the Handoffs arm sends what full history does.
  expect(count("handoffs", "handoff")).toBe(0);

  // The comparison renders for any two arms.
  let markdown = "";
  expect(await evalCommand(["compare", join(home, "evals", "runs", runs.full!.run.id, "run.json"), join(home, "evals", "runs", runs.summary!.run.id, "run.json")], { say: () => {}, ask: async () => "n", write: (text) => (markdown = text) })).toBe(0);
  expect(markdown).toContain("# Evaluation comparison: full → summary");
  expect(markdown).toContain("history.summarise=true");
}, 600_000);
