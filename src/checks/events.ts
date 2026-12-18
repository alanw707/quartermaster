import { createHash } from "node:crypto";
import type { SessionEvent } from "../record.ts";
import type { PermissionDecision } from "../permissions.ts";
import type { CheckConfig } from "./config.ts";
import type { TestResult } from "./parsers.ts";

/**
 * A check's result as the session record holds it (ADR-0022): the `check_run`
 * event. Not a message: it changes nothing sent, and the rebuild check
 * (ADR-0013) passes as before.
 */
export type CheckRun = {
  visual?: import("../browser/visual-config.ts").VisualEvidence;
  name: string;
  command: string;
  definitionHash?: string;
  /** A background command could still change inputs after this check. */
  concurrentJob?: true;
  /** The command's exit code; absent when it did not run, timed out or was stopped. */
  exitCode?: number;
  /** It ran past its `timeoutSeconds`, and it and everything it started were stopped. */
  timedOut?: true;
  /** It did not run: `denied` at the permission prompt (or no one to ask), or `interrupted` (Stop or Ctrl+C). */
  skipped?: "denied" | "interrupted";
  /** Its command was not found: the shell could not start it. */
  missing?: true;
  durationMs: number;
  /** The SHA-256 of its whole output, kept in the session's Output Store (milestone seven); absent when it did not run. */
  outputRef?: string;
  /** The end of its output, a few lines, for a glance. */
  tail?: string;
  /** The files' state it ran on (`fileStateOf`): a later change makes it stale. */
  fileState: string;
  /** HEAD when it ran; null outside git or before the first commit. */
  head: string | null;
  /** Run on the session's starting state (ticket 02). */
  baseline?: true;
  /** The tests its output names, by its `format` (ticket 04); absent for `none`, or when it named none. */
  tests?: TestResult[];
  /** How it was allowed to run, as a shell call's permission is decided. */
  permission: Pick<PermissionDecision, "decision" | "by" | "how"> & Partial<Pick<PermissionDecision, "rules" | "saved" | "notSaved">>;
};

/** Stable across key order changes, including nested browser steps. */
export function definitionHash(check: CheckConfig): string {
  const { name, command, required = true, timeoutSeconds = 600, format = "none", visual } = check;
  const json = JSON.stringify({ name, command, required, timeoutSeconds, format, visual, autoIgnore: check.autoIgnore }, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash("sha256").update(json).digest("hex");
}

/** A `check_run` event read back from a record. */
export type CheckRunEvent = SessionEvent & CheckRun & { type: "check_run" };

export const isCheckRun = (event: SessionEvent): event is CheckRunEvent => event.type === "check_run" && typeof event.name === "string";

/**
 * The state of the files a check runs on (spec: `fileState`): the SHA-256 over
 * HEAD and, sorted by path, each path the session changed with its content
 * after its last change (`file_changed.after`, null for a file removed), as
 * the events up to now hold them. Any later `file_changed` that leaves a file
 * otherwise than before, or a move of HEAD, makes it another state. Pure.
 */
export function fileStateOf(events: readonly SessionEvent[], head: string | null): string {
  const after = new Map<string, string | null>();
  for (const event of events) {
    if (event.type === "restored" && Array.isArray(event.files)) {
      for (const file of event.files) {
        if (file?.result === "applied" && typeof file.path === "string" && (typeof file.after === "string" || file.after === null))
          after.set(file.path, file.after);
      }
    }
    if (event.type !== "file_changed" || typeof event.path !== "string") continue;
    after.set(event.path, typeof event.after === "string" ? event.after : null);
  }
  const lines = [`HEAD ${head ?? "none"}`, ...[...after.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, sha]) => `${path}\0${sha ?? "deleted"}`)];
  return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
}

/**
 * The last HEAD the record knows of: the latest of the `workspace` events', `head_moved`'s
 * `to` and the checks' `head`. Pure; for the verdict, which reads the record only.
 */
export function lastKnownHead(events: readonly SessionEvent[]): string | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type === "head_moved" && typeof event.to === "string") return event.to;
    if (event.type === "check_run" && (typeof event.head === "string" || event.head === null)) return event.head as string | null;
    if (event.type === "workspace") {
      const head = (event.git as { head?: unknown } | undefined)?.head;
      return typeof head === "string" ? head : null;
    }
  }
  return null;
}

/** How long a check took, said briefly: "0.4s", "12s", "3m 5s". */
export function took(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** One check's result in words, as `qm run` prints it and the Exchange shows it: `typecheck: failed, exit 2 (3.1s)`. Pure. */
export function checkRunWords(run: Pick<CheckRun, "name" | "exitCode" | "timedOut" | "skipped" | "missing" | "durationMs" | "baseline">): string {
  const what = run.skipped === "denied"
    ? "not run (denied)"
    : run.skipped === "interrupted"
      ? "stopped"
      : run.missing
        ? "command not found"
        : run.timedOut
          ? `timed out after ${took(run.durationMs)}`
          : run.exitCode === 0
            ? `passed (${took(run.durationMs)})`
            : `failed, exit ${run.exitCode} (${took(run.durationMs)})`;
  return `${run.baseline ? "baseline " : ""}check ${run.name}: ${what}`;
}
