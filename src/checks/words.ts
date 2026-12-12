/**
 * A check's result in words (milestone nine, ticket 05), for `qm verify` and the app's Checks tab
 * alike. Pure, and free of Node's modules, so the app's bundle can take it.
 */

/** How long a run took: "0.4s", "12s", "3m 5s". */
export function took(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** A run's result in a word or two: "passed", "failed, exit 1", "timed out", "not run", "stopped", "command not found". */
export function resultWords(run: { exitCode?: number; timedOut?: true; skipped?: "denied" | "interrupted"; missing?: true }): string {
  if (run.skipped) return run.skipped === "interrupted" ? "stopped" : "not run";
  if (run.missing) return "command not found";
  if (run.timedOut) return "timed out";
  return run.exitCode === 0 ? "passed" : `failed, exit ${run.exitCode}`;
}
