/**
 * A line diff, as a write or an edit changes a file: removed lines marked `-`,
 * added `+`, and long runs of unchanged lines folded to a count. Computed by
 * the `diff` library's `diffLines`.
 */
import { diffLines } from "diff";

/** Unchanged lines kept on each side of a change; a longer run between changes is folded. */
const CONTEXT = 3;

export type DiffRow =
  | { kind: "add" | "del" | "same"; text: string; oldLine?: number; newLine?: number }
  | { kind: "fold"; count: number };

/** The lines of a change's text, without the empty one after its last newline. */
function linesOf(value: string): string[] {
  const lines = value.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** The rows of the diff from `before` to `after`, unchanged runs folded, and how many lines each side changed. */
export function diffRows(before: string, after: string): { rows: DiffRow[]; added: number; removed: number } {
  const rows: DiffRow[] = [];
  let oldLine = 1;
  let newLine = 1;
  let added = 0;
  let removed = 0;
  const changes = diffLines(before, after);
  for (const [index, change] of changes.entries()) {
    const lines = linesOf(change.value);
    if (change.added) {
      for (const text of lines) rows.push({ kind: "add", text, newLine: newLine++ });
      added += lines.length;
    } else if (change.removed) {
      for (const text of lines) rows.push({ kind: "del", text, oldLine: oldLine++ });
      removed += lines.length;
    } else {
      const first = index === 0;
      const last = index === changes.length - 1;
      // Kept: the lines next to a change. At the start or the end of the file only one side touches one.
      const head = first ? 0 : CONTEXT;
      const tail = last ? 0 : CONTEXT;
      const same = (text: string) => ({ kind: "same" as const, text, oldLine: oldLine++, newLine: newLine++ });
      if (lines.length <= head + tail + 1) {
        for (const text of lines) rows.push(same(text));
      } else {
        for (const text of lines.slice(0, head)) rows.push(same(text));
        const folded = lines.length - head - tail;
        rows.push({ kind: "fold", count: folded });
        oldLine += folded;
        newLine += folded;
        for (const text of lines.slice(lines.length - tail)) rows.push(same(text));
      }
    }
  }
  return { rows, added, removed };
}

const MARK = { add: "+", del: "-", same: " " } as const;

/**
 * The diff from `before` to `after`. `numbered`: show each side's line
 * numbers, for a whole file; an edit's snippet has no place in the file to number from.
 */
export function LineDiff({ before, after, numbered = false }: { before: string; after: string; numbered?: boolean }) {
  const { rows } = diffRows(before, after);
  return (
    <table class="diff">
      <tbody>
        {rows.map((row) =>
          row.kind === "fold" ? (
            <tr class="fold">
              <td colSpan={numbered ? 4 : 2}>{`… ${row.count} unchanged line${row.count === 1 ? "" : "s"}`}</td>
            </tr>
          ) : (
            <tr class={row.kind}>
              {numbered && <td class="ln">{row.oldLine ?? ""}</td>}
              {numbered && <td class="ln">{row.newLine ?? ""}</td>}
              <td class="mark">{MARK[row.kind]}</td>
              <td class="code">{row.text}</td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

/** "+3 -1": how many lines a diff adds and removes. */
export function diffCounts(before: string, after: string): string {
  const { added, removed } = diffRows(before, after);
  return `+${added} -${removed}`;
}
