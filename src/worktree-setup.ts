/**
 * A new worktree's setup (`worktrees.setup`): a command, such as `bun install --frozen-lockfile`, run once in a
 * worktree Quartermaster made, before its baseline. A fresh worktree has none of the files git ignores
 * (`node_modules`), so without it the baseline fails for a reason that is not the code's, and new failures cannot
 * be told from existing ones. It is decided as a shell call of its command would be, and recorded as
 * `worktree_setup` (ADR-0003). When it fails, no baseline runs: the model is told, and a worker's report says so.
 */
import type { CheckRun } from "./checks/events.ts";
import { took } from "./checks/events.ts";

/** The setup as the session record holds it: the `worktree_setup` event. */
export type WorktreeSetupRun = {
  command: string;
  timeoutSeconds: number;
  /** The command's exit code; absent when it did not run, timed out or was stopped. */
  exitCode?: number;
  timedOut?: true;
  /** It did not run: denied at the permission prompt (or no one to ask), or stopped. */
  skipped?: "denied" | "interrupted";
  /** Its command was not found. */
  missing?: true;
  durationMs: number;
  /** The SHA-256 of its whole output, in the session's Output Store; absent when it did not run. */
  outputRef?: string;
  /** The end of its output. */
  tail?: string;
  /** Whether it succeeded: exit code 0. The baseline runs only then. */
  ok: boolean;
  permission: CheckRun["permission"];
};

/** What went wrong, in a few words, or undefined when it succeeded. Pure. */
function failureWords(run: Pick<WorktreeSetupRun, "ok" | "exitCode" | "timedOut" | "skipped" | "missing" | "durationMs">): string | undefined {
  if (run.ok) return undefined;
  if (run.skipped === "denied") return "not run (denied)";
  if (run.skipped === "interrupted") return "stopped";
  if (run.missing) return "command not found";
  if (run.timedOut) return `timed out after ${took(run.durationMs)}`;
  return `failed, exit ${run.exitCode} (${took(run.durationMs)})`;
}

/** One line, as `qm run` prints it: `worktree setup bun install: passed (4.2s)`. Pure. */
export function setupWords(run: Pick<WorktreeSetupRun, "command" | "ok" | "exitCode" | "timedOut" | "skipped" | "missing" | "durationMs">): string {
  const failed = failureWords(run);
  return `worktree setup ${run.command}: ${failed ?? `passed (${took(run.durationMs)})`}${failed ? "; no baseline was run" : ""}`;
}

/**
 * What the model and a worker's report are told of a setup that failed, or undefined when it succeeded: the
 * command, how it failed, and the end of its output. Pure.
 */
export function setupFailureText(run: WorktreeSetupRun): string | undefined {
  const failed = failureWords(run);
  if (!failed) return undefined;
  const tail = run.tail?.trim() ? `\n\n\`\`\`\n${run.tail.trim()}\n\`\`\`` : "";
  return `The worktree's setup \`${run.command}\` (worktrees.setup) ${failed}. No baseline was run, so the checks cannot tell new failures from existing ones; the worktree may lack dependencies.${tail}`;
}
