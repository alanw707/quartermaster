/**
 * Milestone six, spec section 5: which calls are exploration (grouped into one
 * "Explored" row) and which searches found nothing (dimmed, not failed). Pure,
 * so bun test reaches it.
 */
import { describeCommand } from "../format.ts";

/** A shell result's text, split into its exit code and the output after it (src/tools/shell.ts writes "Exit code: N" first). */
export function shellOutput(text: string): { exitCode?: number; output: string } {
  const match = /^Exit code: (-?\d+)\n\n?/.exec(text);
  if (!match) return { output: text };
  return { exitCode: Number(match[1]), output: text.slice(match[0].length) };
}

/** The tools that only look: a run of them folds into one Explored row. */
export const EXPLORING = new Set(["read", "ls", "find", "grep"]);

/** Commands that search, whose exit code 1 with nothing printed means "no matches", not a failure. */
const SEARCHES = /^(?:grep|rg|findstr|select-string|git\s+grep)\b/i;

type Result = { text: string; isError: boolean };

/**
 * A search that found nothing: a `grep` call's "No matches…", or a shell search
 * command that exited 1 and printed nothing. Shown dimmed, not as a failure.
 */
export function foundNothing(name: string, args: Record<string, unknown>, result: Result | undefined): boolean {
  if (!result || result.isError) return false;
  if (name === "grep") return result.text.startsWith("No matches");
  if (name !== "shell" || typeof args.command !== "string") return false;
  const { exitCode, output } = shellOutput(result.text);
  return exitCode === 1 && output.trim() === "" && SEARCHES.test(describeCommand(args.command).main);
}

/** A call that failed: an error, or a shell exit code other than 0 that is not a search that found nothing. */
export function failed(name: string, args: Record<string, unknown>, result: Result | undefined): boolean {
  if (!result) return false;
  if (result.isError) return true;
  if (name !== "shell") return false;
  return (shellOutput(result.text).exitCode ?? 0) !== 0 && !foundNothing(name, args, result);
}

/** What grouping needs of a row of a turn (turns.tsx `Row`). */
export type GroupableRow = { key: string | number; toolName?: string; silent?: boolean; pending?: string };

/**
 * Each run of two or more consecutive exploring calls (`read`, `ls`, `find`, `grep`) replaced
 * by one row, `make(run)`. Between the calls only silent rows may stand (their results, shown
 * in their cards, and read-only permission decisions); anything else ends the run. A run still
 * forming in the running turn is one row from its second call on, keyed by its first row, so it
 * grows in place.
 */
export function groupExploration<R extends GroupableRow>(rows: readonly R[], make: (run: R[]) => R): R[] {
  const out: R[] = [];
  let run: R[] = [];
  const flush = () => {
    const calls = run.filter((row) => row.toolName !== undefined).length;
    if (calls >= 2) {
      // Silent rows after the last call belong to what follows, not to the group.
      const last = run.findLastIndex((row) => row.toolName !== undefined);
      out.push(make(run.slice(0, last + 1)), ...run.slice(last + 1));
    } else out.push(...run);
    run = [];
  };
  for (const row of rows) {
    if (row.toolName !== undefined && EXPLORING.has(row.toolName)) run.push(row);
    else if (row.silent && run.length > 0) run.push(row);
    else {
      flush();
      out.push(row);
    }
  }
  flush();
  return out;
}

/** "a.ts, b.ts, /pattern/ in src", cut to about `max` characters with "and N more". */
export function exploredLine(subjects: readonly string[], max = 90): string {
  let line = "";
  for (let n = 0; n < subjects.length; n++) {
    const next = line ? `${line}, ${subjects[n]}` : subjects[n]!;
    if (next.length > max && n > 0) return `${line} and ${subjects.length - n} more`;
    line = next;
  }
  return line;
}
