import { runVisual } from "../browser/visual.ts";
import type { CheckConfig } from "./config.ts";
import { definitionHash, type CheckRun } from "./events.ts";
import { runCheck, type RunCheckOptions } from "./run.ts";
import { parseTests } from "./parsers.ts";

export function checkAction(check: CheckConfig) {
  return check.visual ? { tool: "browser", args: check.visual } :
    { tool: "shell", args: { command: check.command, timeout: check.timeoutSeconds } };
}

/** Each client owns its permission prompt. The evidence and verdict inputs are identical. */
export async function executeCheck(check: CheckConfig, cwd: string, options: RunCheckOptions & {
  started: number;
  dir: string;
  origins: readonly string[] | null;
  permission: CheckRun["permission"];
  fileState: string;
  head: string | null;
  baseline?: boolean;
}): Promise<CheckRun> {
  const { started, permission, fileState, head, baseline } = options;
  const base = { name: check.name, command: check.command, definitionHash: definitionHash(check), fileState, head,
    ...(baseline ? { baseline: true as const } : {}), permission };
  if (permission.decision === "denied" || options.signal?.aborted) {
    return { ...base, skipped: permission.by === "interrupt" || options.signal?.aborted ? "interrupted" : "denied", durationMs: Date.now() - started };
  }
  const result = check.visual ? await runVisual(check, cwd, options) : await runCheck(check, cwd, options);
  const tests = result.exitCode !== undefined && !result.missing ? parseTests(check.format, result.output) : undefined;
  return {
    ...base,
    ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
    ...(result.timedOut ? { timedOut: true } : {}),
    ...(result.missing ? { missing: true } : {}),
    ...(result.interrupted ? { skipped: "interrupted" } : {}),
    durationMs: result.durationMs,
    ...(result.visual ? { visual: result.visual } : {}),
    outputRef: result.outputRef,
    tail: result.tail,
    ...(tests?.length ? { tests } : {}),
  };
}
