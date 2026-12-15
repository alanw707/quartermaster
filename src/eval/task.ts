import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { checkListProblem, filledCheck, type CheckConfig } from "../checks/config.ts";

/**
 * Evaluation tasks (milestone nine, ticket 07): a task is a folder holding
 * `task.json`, fixed and repeatable:
 *
 *   {
 *     "repo": "../../",                 a path (from the task's folder) or a git URL
 *     "revision": "3f2a9c1",            the commit every trial starts from
 *     "prompt": "Fix the failing ...",  the one message the headless session is sent
 *     "checks": [{ "name": "tests", "command": "bun test" }],   optional: the project's own checks at the revision when left out
 *     "setup": "bun install",           optional: a command run in the worktree before the session
 *     "timeoutMinutes": 30,             optional: how long the session may run (default 30)
 *     "description": "..."              optional: words for people, not sent
 *   }
 *
 * A suite is a folder of task folders (each with its `task.json`), or one task
 * folder. Pure apart from reading the files.
 */

export const DEFAULT_TIMEOUT_MINUTES = 30;
/** The longest a trial's session may be given: a day. */
export const MAX_TIMEOUT_MINUTES = 24 * 60;

/** A task as `task.json` gives it, with its defaults filled in. */
export type EvalTask = {
  /** The task's folder name: how the run and the comparison name it. */
  name: string;
  /** The task's folder. */
  folder: string;
  /** SHA-256 of `task.json` as read: two runs of "the same task" are of the same file. */
  hash: string;
  /** A local repository's folder (resolved from the task's folder), or a git URL. */
  repo: string;
  /** True when `repo` is a git URL, cloned once into Quartermaster's home. */
  remote: boolean;
  revision: string;
  prompt: string;
  recoveryPrompt?: string;
  /** The task's own checks; undefined to use the project's checks at the revision. */
  checks?: CheckConfig[];
  setup?: string;
  timeoutMinutes: number;
  description?: string;
};

export class TaskError extends Error {}

const FIELDS = ["repo", "revision", "prompt", "recoveryPrompt", "checks", "setup", "timeoutMinutes", "description"];

/** A git URL rather than a path: `https://`, `ssh://`, `git://`, `file://`, or `user@host:path`. */
export const isGitUrl = (repo: string) => /^(https?|ssh|git|file):\/\//i.test(repo) || /^[\w.-]+@[\w.-]+:/.test(repo);

/**
 * What is wrong with a parsed `task.json`, as the end of `<file> ...`, or
 * undefined when it is right. Pure.
 */
export function taskProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return 'is not an object with "repo", "revision" and "prompt"';
  const v = value as Record<string, unknown>;
  const stranger = Object.keys(v).find((key) => !FIELDS.includes(key));
  if (stranger !== undefined) return `has "${stranger}", which a task does not have (it has ${FIELDS.map((f) => `"${f}"`).join(", ")})`;
  if (typeof v.repo !== "string" || !v.repo.trim()) return 'has no "repo": a repository\'s folder or git URL';
  if (typeof v.revision !== "string" || !v.revision.trim()) return 'has no "revision": the commit each trial starts from';
  if (v.revision.trim().startsWith("-")) return 'has a "revision" that starts with "-"';
  if (typeof v.prompt !== "string" || !v.prompt.trim()) return 'has no "prompt": the message the session is sent';
  if (v.recoveryPrompt !== undefined && (typeof v.recoveryPrompt !== "string" || !v.recoveryPrompt.trim())) return 'has an empty or invalid "recoveryPrompt"';
  if (v.checks !== undefined) {
    const problem = checkListProblem(v.checks);
    if (problem) return `has a "checks" that ${problem}`;
  }
  if (v.setup !== undefined && (typeof v.setup !== "string" || !v.setup.trim())) return 'has a "setup" that is not a command line';
  if (
    v.timeoutMinutes !== undefined &&
    !(typeof v.timeoutMinutes === "number" && v.timeoutMinutes > 0 && v.timeoutMinutes <= MAX_TIMEOUT_MINUTES)
  ) {
    return `has a "timeoutMinutes" that is not a number of minutes above 0 and at most ${MAX_TIMEOUT_MINUTES}`;
  }
  if (v.description !== undefined && typeof v.description !== "string") return 'has a "description" that is not text';
  return undefined;
}

/** Read and check one task folder's `task.json`. `TaskError` naming the file when it cannot be used. */
export function loadTask(folder: string): EvalTask {
  const file = join(folder, "task.json");
  if (!existsSync(file)) throw new TaskError(`${file} does not exist`);
  const text = readFileSync(file, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new TaskError(`${file} is not JSON: ${(error as Error).message}`);
  }
  const problem = taskProblem(value);
  if (problem) throw new TaskError(`${file} ${problem}`);
  const v = value as Record<string, any>;
  const remote = isGitUrl(v.repo);
  return {
    name: basename(resolve(folder)),
    folder: resolve(folder),
    hash: createHash("sha256").update(text, "utf8").digest("hex"),
    repo: remote ? v.repo : isAbsolute(v.repo) ? resolve(v.repo) : resolve(folder, v.repo),
    remote,
    revision: v.revision.trim(),
    prompt: v.prompt,
    ...(v.recoveryPrompt ? { recoveryPrompt: v.recoveryPrompt } : {}),
    ...(v.checks !== undefined ? { checks: (v.checks as Record<string, unknown>[]).map(filledCheck) } : {}),
    ...(v.setup !== undefined ? { setup: v.setup } : {}),
    timeoutMinutes: v.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES,
    ...(v.description !== undefined ? { description: v.description } : {}),
  };
}

/**
 * The tasks of a suite: the folder itself when it holds `task.json`, else
 * each folder in it that does, by name. `TaskError` when there is none, or
 * any task cannot be used: a suite runs whole or not at all.
 */
export function loadSuite(suite: string): EvalTask[] {
  const dir = resolve(suite);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new TaskError(`${dir} is not a folder`);
  if (existsSync(join(dir, "task.json"))) return [loadTask(dir)];
  const tasks = readdirSync(dir)
    .sort()
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isDirectory() && existsSync(join(path, "task.json")))
    .map(loadTask);
  if (tasks.length === 0) throw new TaskError(`${dir} holds no task: a task is a folder with a task.json`);
  return tasks;
}
