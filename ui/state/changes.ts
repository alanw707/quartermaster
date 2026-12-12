/**
 * The drawer's Changes tab (milestone eight, ticket 06): the words and rows
 * it shows, worked out apart from the view so they can be tested.
 */
import type { ChangedFile, PlannedFile, RestoreSummary } from "../../src/serve/changes-api.ts";

export type { ChangedFile, ChangedTurn, ChangesView, PlannedFile, PlanView, RestoreDone, RestoreSummary } from "../../src/serve/changes-api.ts";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What a restore undid: "turn 2", "a.txt in turn 2", or "a.txt". */
export function restoreScope({ turn, file }: { turn?: number; file?: string }): string {
  if (file !== undefined) return turn !== undefined ? `${file} in turn ${turn}` : file;
  return `turn ${turn}`;
}

/** The quiet line a restore leaves: "Restored turn 2: 3 files, 1 left in conflict". */
export function restoreLine(summary: RestoreSummary): string {
  const parts = [plural(summary.applied, "file")];
  if (summary.partial) parts.push(`${summary.partial} partially restored with conflicts remaining`);
  if (summary.conflict > 0) parts.push(`${summary.conflict} left in conflict`);
  if (summary.skipped > 0) parts.push(`${summary.skipped} skipped`);
  if (summary.changed > 0) parts.push(`${summary.changed} changed meanwhile and left as ${summary.changed === 1 ? "it is" : "they are"}`);
  return `Restored ${restoreScope(summary)}: ${parts.join(", ")}`;
}

/** What a turn did to a file, and with which tools: "created by write", "changed by edit, write". */
export function changeWords(file: Pick<ChangedFile, "before" | "after" | "by">): string {
  const what = file.before === null ? "created" : file.after === null ? "deleted" : "changed";
  return `${what} by ${file.by.join(", ")}`;
}

/** What a restore will do to a file, in a few words. */
export function plannedWords(file: PlannedFile): string {
  if (file.result === "applied") return file.content === null ? "Will be deleted" : file.now === null ? "Will be recreated" : "Will be restored";
  if (file.result === "conflict") return "Conflict: changed since in the same lines. Left as it is.";
  return `Skipped. ${file.reason[0]?.toUpperCase() ?? ""}${file.reason.slice(1).replace(/\.$/, "")}.`;
}

/** The confirm's label: "Restore 3 files". */
export function confirmLabel(files: readonly PlannedFile[], partial = 0): string {
  return `Restore ${plural(partial + files.filter((file) => file.result === "applied").length, "file")}`;
}

export type HunkRow = { kind: "add" | "del" | "same" | "head"; text: string };

/** The rows of unified diff lines (`@@`, then ` `, `-`, `+`), as a conflict's hunk is given. */
export function hunkRows(unified: string): HunkRow[] {
  return unified
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("\\"))
    .map((line): HunkRow => {
      if (line.startsWith("@@")) return { kind: "head", text: line };
      const kind = line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "same";
      return { kind, text: line.slice(1) };
    });
}
