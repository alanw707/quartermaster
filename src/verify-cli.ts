import { runVisual } from "./browser/visual.ts";
import { parseArgs } from "node:util";
import { printEvent } from "./cli-output.ts";
import { checkRunWords, fileStateOf, type CheckRun } from "./checks/events.ts";
import type { CheckConfig } from "./checks/config.ts";
import { runCheck } from "./checks/run.ts";
import { verdictLines, verdictSentence, verdictView } from "./checks/view.ts";
import { headOf } from "./checkpoints/git.ts";
import { FileOutputStore, outputsDir } from "./context/output-store.ts";
import { proposePrefix, ruleBook } from "./permission-rules.ts";
import { decide, isPermissionLevel, type PermissionLevel } from "./permissions.ts";
import { appendToIdleRecord, lastEnd, readRecord, RecordBusy, type SessionEvent } from "./record.ts";
import { findRecord, ReprintError } from "./reprint.ts";
import { runningIn } from "./running-mark.ts";
import type { ShellChoice } from "./tools/shell.ts";
import { chooseShell } from "./tools/shell.ts";

/**
 * `qm verify <session> [--status]` (milestone nine, ticket 05): run a session's checks in its
 * folder, as `/verify` does in a running session, record each result in its record, and print
 * the verdict. `--status` prints the verdict as the record has it, running nothing.
 *
 * The session must not be running (it records its own checks: `/verify` or Verify there). The
 * checks are those its start recorded, each decided as a shell call of its command would be at
 * the session's permission level and under the rules, asked on the terminal; the baseline is
 * not run again, as the starting state is gone.
 */

/** Thrown for a command called wrongly, or a session that cannot be verified; the CLI prints the message. */
export class VerifyError extends Error {}

export type VerifyIo = {
  out: (text: string) => void;
  err: (text: string) => void;
  /** The developer's answer to a prompt; undefined when input has ended. */
  readAnswer: (signal?: AbortSignal) => Promise<string | undefined>;
  /** Stops the checks running (Ctrl+C). */
  signal?: AbortSignal;
};

const USAGE = "usage: qm verify <session> [--status]";

/** The checks and known failures a session's start recorded. */
function recordedChecks(events: readonly SessionEvent[]): CheckConfig[] {
  const start = events.find((event) => event.type === "session_start");
  const list = (start?.settings as { checks?: { list?: unknown } } | undefined)?.checks?.list;
  return Array.isArray(list) ? (list as CheckConfig[]) : [];
}

/** The shell the session ran its commands in, as its start recorded it. */
function recordedShell(start: SessionEvent): Pick<ShellChoice, "name" | "program"> {
  if (start.shell === "bash") {
    const bash = chooseShell("bash");
    if (!bash) throw new VerifyError("the session ran its commands in Git Bash, which was not found. Install Git for Windows or set QM_GIT_BASH.");
    return bash;
  }
  return typeof start.shell === "string" && (start.shell === "pwsh" || start.shell === "powershell") ? { name: "powershell", program: start.shell } : chooseShell("powershell")!;
}

/** Run `qm verify`; returns the exit code: 0 when verified, 2 when not. */
export async function verifyCommand(args: string[], io: VerifyIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, options: { status: { type: "boolean" } }, allowPositionals: true });
  } catch {
    throw new VerifyError(USAGE);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1 || positionals[0]!.startsWith("-")) throw new VerifyError(USAGE);
  let path: string;
  try {
    path = findRecord(positionals[0]!);
  } catch (error) {
    if (error instanceof ReprintError) throw new VerifyError(error.message);
    throw error;
  }
  const read = () => readRecord(path, () => {});
  const events = read();
  const start = events.find((event) => event.type === "session_start");
  if (!start) throw new VerifyError(`the record ${path} has no session_start`);
  const id = String(start.sessionId);
  const cwd = String(start.cwd);
  const checks = recordedChecks(events);

  if (!values.status) {
    if (!lastEnd(events) && runningIn(id) !== undefined) {
      throw new VerifyError(`session ${id} is running: run its checks there (/verify, or Verify in the app).`);
    }
    if (checks.length === 0) {
      io.err(`qm: session ${id} has no checks: name them under "checks" in .quartermaster/config.json, for the sessions started after.\n`);
    } else {
      await runAll(path, id, cwd, start, checks, io);
    }
  }
  const now = read();
  const head = headOf(cwd);
  const view = verdictView(now, { head });
  for (const line of verdictLines(view)) io.out(`${line}\n`);
  io.out(`${verdictSentence(view)}\n`);
  return view.verified ? 0 : 2;
}

/** Each check, decided, run unless denied, and appended to the ended session's record. */
async function runAll(path: string, id: string, cwd: string, start: SessionEvent, checks: readonly CheckConfig[], io: VerifyIo): Promise<void> {
  const level: PermissionLevel = typeof start.permissionLevel === "string" && isPermissionLevel(start.permissionLevel) ? start.permissionLevel : "ask";
  const rules = ruleBook(cwd);
  const shell = recordedShell(start);
  const store = new FileOutputStore(outputsDir(id));
  const print = (event: Parameters<typeof printEvent>[0]) => printEvent(event, io.out, io.err);
  io.err(`qm: running ${checks.length === 1 ? "1 check" : `${checks.length} checks`} in ${cwd} (Ctrl+C stops them).\n`);
  let n = 0;
  for (const check of checks) {
    const started = Date.now();
    const toolCallId = `check-verify-${++n}-${id}`;
    const tool = check.visual ? "browser" : "shell";
    const args = check.visual ?? { command: check.command, timeout: check.timeoutSeconds };
    let permission: CheckRun["permission"];
    if (io.signal?.aborted) {
      permission = { decision: "denied", by: "interrupt", how: "asked" };
    } else {
      const proposal = check.visual ? undefined : proposePrefix(check.command);
      const decision = await decide(
        {
          level,
          ask: (description) =>
            print({ type: "permission_asked", toolCallId, name: tool, arguments: args, description: `${description}\n(the check "${check.name}")`, ...(proposal ? { proposal } : {}) }),
          askPrefix: (proposal, problem) => print({ type: "permission_prefix_asked", toolCallId, name: tool, proposal, ...(problem ? { problem } : {}) }),
          readAnswer: io.readAnswer,
          rules,
          ...(io.signal ? { signal: io.signal } : {}),
        },
        tool,
        args,
      );
      print({ type: "permission_decided", toolCallId, name: tool, ...decision });
      permission = decision;
    }
    const head = headOf(cwd);
    const base = { name: check.name, command: check.command, fileState: fileStateOf(readRecord(path, () => {}), head), head, permission };
    let fields: CheckRun;
    if (permission.decision === "denied") {
      fields = { ...base, skipped: permission.by === "interrupt" ? "interrupted" : "denied", durationMs: Date.now() - started };
    } else {
      const result = check.visual ? await runVisual(check, cwd, {dir: store.dir, store, origins: (start.settings as {browser?: {origins?: string[]}})?.browser?.origins ?? null, ...(io.signal ? {signal: io.signal} : {})}) : await runCheck(check, cwd, { shell, store, ...(io.signal ? { signal: io.signal } : {}) });
      fields = {
        ...base,
        ...(result.exitCode !== undefined ? { exitCode: result.exitCode } : {}),
        ...(result.timedOut ? { timedOut: true as const } : {}),
        ...(result.missing ? { missing: true as const } : {}),
        ...(result.interrupted ? { skipped: "interrupted" as const } : {}),
        durationMs: result.durationMs,
        ...(result.visual ? {visual: result.visual} : {}),
        outputRef: result.outputRef,
        tail: result.tail,
      };
    }
    try {
      await appendToIdleRecord(path, "check_run", fields);
    } catch (error) {
      if (error instanceof RecordBusy) throw new VerifyError(`${error.message}. The check's result was not recorded.`);
      throw error;
    }
    io.err(`qm: ${checkRunWords(fields)}\n`);
  }
}

/**
 * The line `qm run` ends with (ticket 05): the verdict, when the session changed files and has
 * checks; undefined otherwise, so a session that only talked says nothing of checks.
 */
export function runEndLine(events: readonly SessionEvent[], found: { verified: boolean; whyNot: string[]; checks: readonly unknown[] }): string | undefined {
  if (found.checks.length === 0 || !events.some((event) => event.type === "file_changed")) return undefined;
  // The checks that ran after the last turn already printed this verdict ("qm: not verified: …"),
  // so it is said again only when files changed after the last run: then the closing line is news.
  const lastChange = events.findLastIndex((event) => event.type === "file_changed");
  const lastRun = events.findLastIndex((event) => event.type === "check_run" && !(event as { baseline?: boolean }).baseline);
  if (lastRun > lastChange) return undefined;
  return `qm: ${verdictSentence(found)}`;
}
