/**
 * What of a reply still streaming can be drawn as markdown now (milestone six,
 * "Messages render cleanly, streaming too"). markdown-it renders whatever it is
 * given; the trouble is a block that means something else once its next line
 * arrives. A table is only a table once its `|---|` row exists, so its header
 * row alone would show as a paragraph of pipes. A line holding nothing but a
 * block marker (`-`, `1.`, `#`, two backticks of a fence) shows as that raw
 * marker. Such an unfinished last block is held back until it can be parsed;
 * everything before it is drawn as it is. A finished reply is drawn whole.
 *
 * An open code fence is drawn: markdown-it closes it at the end of the text, so
 * its lines already show as code.
 */

/** A fence's opening line: up to three spaces, then three or more backticks or tildes, then the info string. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** A table's delimiter row: cells of dashes, each with an optional colon either side. */
const DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
/** A line that is nothing yet but a block marker, or the start of a fence still being typed. */
const MARKER_ONLY = /^\s*(?:[-*+]|\d{1,9}[.)]|#{1,6}|>|`{1,}[^`\s]*|~{1,}[^~\s]*|\|)?\s*$/;

type Fence = { char: string; length: number };

/** Whether `line` closes `fence`: the same character, at least as many, and nothing after but spaces. */
function closes(line: string, fence: Fence): boolean {
  const match = FENCE.exec(line);
  if (!match) return false;
  const marks = match[1]!;
  return marks[0] === fence.char && marks.length >= fence.length && match[2]!.trim() === "";
}

/** The part of `text`, a reply still streaming, that is drawn now. */
export function settledMarkdown(text: string): string {
  const lines = text.split("\n");
  // The last line is unfinished until its newline arrives (then it is "", and finished).
  const partial = lines.at(-1)!;
  let fence: Fence | undefined;
  /** The index of the first line of the last block outside a fence. */
  let blockStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (fence) {
      if (closes(line, fence)) {
        fence = undefined;
        blockStart = i + 1;
      }
      continue;
    }
    const open = FENCE.exec(line);
    // A fence still being typed on the last line is not open yet: its info string may be unfinished.
    if (open && !(i === lines.length - 1 && line === partial && partial !== "")) {
      fence = { char: open[1]![0]!, length: open[1]!.length };
      blockStart = i;
      continue;
    }
    // The empty last line after a final newline is no blank line: nothing follows it yet.
    if (line.trim() === "" && i < lines.length - 1) blockStart = i + 1;
  }
  if (fence) return text;

  let kept = lines;
  // A trailing line that is only a marker so far shows nothing until it says more.
  if (partial !== "" && MARKER_ONLY.test(partial)) kept = lines.slice(0, -1);
  // A table whose delimiter row has not arrived yet is held back whole.
  // Only a finished delimiter row counts: one still arriving may not match the header's cells yet.
  const block = kept.slice(blockStart);
  const finished = partial === "" || kept.length < lines.length ? block : block.slice(0, -1);
  const first = block.find((line) => line.trim() !== "");
  if (first?.trimStart().startsWith("|") && !finished.some((line) => DELIMITER.test(line) && line.includes("-"))) kept = kept.slice(0, blockStart);
  return kept.join("\n");
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Pace small deltas and catch up quickly on bursts. Never split a visible character. */
export function revealLength(text: string): number {
  // Re-parsing a streaming Markdown block on every animation frame can cost
  // more than the frame budget. Publish a queued line-sized burst in one go.
  if (text.length <= 2 || text.length >= 64) return text.length;
  const target = Math.max(2, Math.ceil(text.length / 6));
  const last = graphemes.segment(text).containing(target - 1)!;
  return last.index + last.segment.length;
}
