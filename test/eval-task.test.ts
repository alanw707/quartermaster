import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isGitUrl, loadSuite, loadTask, taskProblem, TaskError } from "../src/eval/task.ts";
import { classify } from "../src/eval/outcome.ts";
import type { Verdict } from "../src/checks/verdict.ts";

/** Evaluation tasks (milestone nine, ticket 07): `task.json` read, checked and given its defaults. */

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder(): string {
  const root = mkdtempSync(join(tmpdir(), "qm-eval-task-"));
  roots.push(root);
  return root;
}

function writeTask(dir: string, value: unknown): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "task.json"), typeof value === "string" ? value : JSON.stringify(value));
  return dir;
}

const good = { repo: "../repo", revision: "abc123", prompt: "Fix it." };

test("a task with only repo, revision and prompt gets its defaults; a relative repo is from the task's folder", () => {
  const root = folder();
  const task = loadTask(writeTask(join(root, "suite", "fix-it"), good));
  expect(task).toMatchObject({ name: "fix-it", repo: join(root, "suite", "repo"), remote: false, revision: "abc123", prompt: "Fix it.", timeoutMinutes: 30 });
  expect(task.checks).toBeUndefined();
  expect(task.setup).toBeUndefined();
  expect(task.hash).toMatch(/^[0-9a-f]{64}$/);
});

test("a task's checks are checked as the config's and filled in; setup, timeout and a git URL are kept", () => {
  const root = folder();
  const task = loadTask(
    writeTask(join(root, "t"), {
      ...good,
      repo: "https://example.com/r.git",
      checks: [{ name: "tests", command: "bun test" }],
      setup: "bun install",
      timeoutMinutes: 5,
      description: "words",
    }),
  );
  expect(task).toMatchObject({ remote: true, repo: "https://example.com/r.git", setup: "bun install", timeoutMinutes: 5, description: "words" });
  expect(task.checks).toEqual([{ name: "tests", command: "bun test", required: true, timeoutSeconds: 600, format: "none" }]);
  expect(isGitUrl("git@github.com:o/r.git")).toBe(true);
  expect(isGitUrl("file:///D:/repos/r")).toBe(true);
  expect(isGitUrl("../r")).toBe(false);
  expect(isGitUrl("D:\\repos\\r")).toBe(false);
});

test("a task that will not do is refused, saying what is wrong", () => {
  const cases: [unknown, string][] = [
    [[], 'is not an object with "repo", "revision" and "prompt"'],
    [{ ...good, model: "x" }, 'has "model", which a task does not have'],
    [{ ...good, repo: "" }, 'has no "repo"'],
    [{ ...good, revision: undefined }, 'has no "revision"'],
    [{ ...good, revision: "--all" }, 'has a "revision" that starts with "-"'],
    [{ ...good, prompt: "  " }, 'has no "prompt"'],
    [{ ...good, checks: [{ name: "t" }] }, `has a "checks" that has a check "t" whose "command" is not a command line`],
    [{ ...good, checks: {} }, 'has a "checks" that is not a list of checks'],
    [{ ...good, setup: 3 }, 'has a "setup" that is not a command line'],
    [{ ...good, timeoutMinutes: 0 }, 'has a "timeoutMinutes" that is not a number of minutes above 0'],
    [{ ...good, timeoutMinutes: "5" }, 'has a "timeoutMinutes" that is not a number'],
    [{ ...good, description: 1 }, 'has a "description" that is not text'],
  ];
  for (const [value, words] of cases) expect(taskProblem(value)).toContain(words);
  expect(taskProblem(good)).toBeUndefined();
  const root = folder();
  expect(() => loadTask(writeTask(join(root, "bad"), "{ not json"))).toThrow(/task\.json is not JSON/);
  expect(() => loadTask(writeTask(join(root, "worse"), { ...good, prompt: "" }))).toThrow(TaskError);
  expect(() => loadTask(join(root, "none"))).toThrow(/does not exist/);
});

test("a suite is its task folders by name, or one task folder; none, or one bad task, refuses the suite", () => {
  const root = folder();
  const suite = join(root, "suite");
  writeTask(join(suite, "b-second"), good);
  writeTask(join(suite, "a-first"), good);
  mkdirSync(join(suite, "notes"));
  expect(loadSuite(suite).map((t) => t.name)).toEqual(["a-first", "b-second"]);
  expect(loadSuite(join(suite, "b-second")).map((t) => t.name)).toEqual(["b-second"]);
  expect(() => loadSuite(join(suite, "notes"))).toThrow(/holds no task/);
  expect(() => loadSuite(join(root, "missing"))).toThrow(/is not a folder/);
  writeTask(join(suite, "c-bad"), { ...good, revision: "" });
  expect(() => loadSuite(suite)).toThrow(/c-bad.task\.json has no "revision"/);
});

/** A verdict on one required check, with its baseline. */
function verdictOf(outcome: Verdict["checks"][number]["outcome"], baselineExit?: number): Verdict {
  const baseline = baselineExit === undefined ? undefined : ({ exitCode: baselineExit } as never);
  const verified = outcome === "pass";
  return {
    checks: [{ name: "tests", command: "t", required: true, outcome, words: `tests ${outcome}`, ...(baseline ? { baseline } : {}) }],
    verified,
    whyNot: verified ? [] : [`tests ${outcome}`],
    fileState: "x",
  };
}

test("a trial's outcome: error, timeout, completed, regression, false claim, failed, in that order", () => {
  const ran = { timedOut: false, turnOk: true, interrupted: false, filesChanged: 1 };
  expect(classify({ ...ran, error: "no worktree" }).outcome).toBe("error");
  expect(classify({ ...ran, timedOut: true, interrupted: true, verdict: verdictOf("pass", 1) }).outcome).toBe("timeout");
  expect(classify({ ...ran, turnOk: false, verdict: verdictOf("pass", 1) })).toEqual({ outcome: "error", why: "the provider reported an error" });
  expect(classify({ ...ran, verdict: verdictOf("pass", 1) }).outcome).toBe("completed");
  // Passing at the revision, failing after the session.
  expect(classify({ ...ran, verdict: verdictOf("fail-new", 0) }).outcome).toBe("regression");
  // Failing at the revision and still failing, after the model changed files and ended its turn.
  expect(classify({ ...ran, verdict: verdictOf("fail-preexisting", 1) }).outcome).toBe("false-claim");
  // No file changed: no claim, only a failure.
  expect(classify({ ...ran, filesChanged: 0, verdict: verdictOf("fail-preexisting", 1) }).outcome).toBe("failed");
});
