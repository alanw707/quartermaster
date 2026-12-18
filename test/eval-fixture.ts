import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { runEvaluation, type RunFile } from "../src/eval/run.ts";
import type { FakeProvider } from "./fake-provider.ts";
import { nextSecond } from "./harness.ts";

/**
 * Two real evaluation runs over the fake provider, for the comparison's tests
 * (milestone nine, ticket 08): a temporary repository, a suite of three tasks,
 * a baseline run where the model gets one task wrong, and a candidate run where
 * it gets them all right, after one task's `task.json` was changed.
 *
 * Runs in this process: QM_HOME, QM_AGENTS_HOME and the provider's address are
 * set for the duration and put back after; the runs go to `<home>/evals/runs`.
 */

export const EVAL_MODEL = "claude-sonnet-4-5";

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

/** The model writes `content` into `path`, then says it is done. */
const writesThenDone = (path: string, content: string) => [
  { chunks: [], toolUse: { id: `call_${path}`, name: "write", input: { path, content } }, usage: { input: 100, output: 20, cacheRead: 50 } },
  { chunks: ["Done: the check passes now."], usage: { input: 130, output: 10, cacheRead: 50 } },
];

export type TwoRuns = { suite: string; runsDir: string; baseline: { run: RunFile; path: string }; candidate: { run: RunFile; path: string } };

/** In `root`: the repository, the suite and both runs, in `home`. */
export async function twoRuns(fake: FakeProvider, root: string, home: string, agents: string): Promise<TwoRuns> {
  const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, agents: process.env.QM_AGENTS_HOME };
  process.env.QM_HOME = home;
  process.env.QM_AGENTS_HOME = agents;
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  try {
    setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
    const repo = join(root, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "readme.txt"), "a project\n");
    git(repo, "add", ".");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "start");
    const revision = git(repo, "rev-parse", "HEAD");
    const suite = join(root, "suite");
    const writeTask = (name: string, fields: Record<string, unknown>) => {
      mkdirSync(join(suite, name), { recursive: true });
      writeFileSync(join(suite, name, "task.json"), JSON.stringify({ repo, revision, ...fields }, null, 2));
    };
    writeTask("1-fixes", { prompt: "Write fixed.txt saying fixed.", checks: [holds("fixed", "fixed.txt", "fixed")] });
    writeTask("2-claims", { prompt: "Write answer.txt saying right.", checks: [holds("answer", "answer.txt", "right")] });
    writeTask("3-changes", { prompt: "Write three.txt saying three.", checks: [holds("three", "three.txt", "three")] });
    const quiet = { say: () => {}, ask: async () => "n" };

    // The baseline: the model writes the wrong answer to 2-claims and says it is done.
    fake.script(...writesThenDone("fixed.txt", "fixed"), ...writesThenDone("answer.txt", "wrong"), ...writesThenDone("three.txt", "three"));
    const baseline = await runEvaluation({ suite, provider: "anthropic", model: EVAL_MODEL, label: "baseline", ...quiet });
    if (!baseline.ran) throw new Error(baseline.reason);
    // Run ids carry the start second: the candidate starts in a later one.
    await nextSecond();

    // 3-changes is reworded between the runs: the same name, another task.json.
    writeTask("3-changes", { prompt: "Write three.txt saying three, and nothing else.", checks: [holds("three", "three.txt", "three")] });
    fake.script(...writesThenDone("fixed.txt", "fixed"), ...writesThenDone("answer.txt", "right"), ...writesThenDone("three.txt", "three"));
    const candidate = await runEvaluation({ suite, provider: "anthropic", model: EVAL_MODEL, label: "candidate", ...quiet });
    if (!candidate.ran) throw new Error(candidate.reason);
    return { suite, runsDir: join(home, "evals", "runs"), baseline: { run: baseline.run, path: baseline.path }, candidate: { run: candidate.run, path: candidate.path } };
  } finally {
    for (const [key, value] of [["QM_HOME", saved.home], ["QM_ANTHROPIC_BASE_URL", saved.base], ["QM_AGENTS_HOME", saved.agents]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
