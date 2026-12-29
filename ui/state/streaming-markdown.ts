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
        // A complete closer is safe to render, even before its newline.
        if (i === lines.length - 1) return text;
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
  if (fence) {
    // A partial closer would briefly add a line of code, then jerk the
    // transcript back up when the last marker arrives. Keep the prior newline.
    const marks = /^ {0,3}(`+|~+)$/.exec(partial)?.[1];
    if (marks && marks[0] === fence.char && marks.length < fence.length) return text.slice(0, -partial.length);
    return text;
  }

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

/** Characters shown a frame: about 300 a second, a pace that reads as streaming. */
export const REVEAL_MIN = 5;
/** A backlog is shown within this many frames (about a second and a half), however long. */
export const REVEAL_FRAMES = 90;
/** Replies longer than this are shown whole: re-drawing them each frame costs more than it shows. */
export const REVEAL_LIMIT = 4000;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** How much of `text` to show this frame, `perFrame` characters, never splitting a visible character. */
export function revealLength(text: string, perFrame = REVEAL_MIN): number {
  if (text.length <= perFrame) return text.length;
  const last = graphemes.segment(text).containing(perFrame - 1)!;
  return last.index + last.segment.length;
}

/** A line that starts a list item: `-`, `*`, `+`, `1.` or `1)`, then a space or nothing. */
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

/**
 * Where the settled part of a reply still streaming ends: the offset of the
 * start of its last top-level block whose earlier blocks can no longer change
 * as more text arrives, `from` (itself such an offset) when there is none yet.
 * Only the text after `from` is read, so a growing reply is read once in all.
 *
 * A block starts after a blank line or a closed fence, outside any fence, on
 * a finished line that starts in its first column and is no list item: what
 * comes before it is then a block of its own (an indented line or a list item
 * could still belong to the list or quote before it). Rendered by itself, the
 * text before the offset draws as it does within the whole reply.
 */
export function settledBlockEnd(text: string, from = 0): number {
  let fence: Fence | undefined;
  let end = from;
  /** The previous line ended a block: blank, or a fence's close. */
  let after = false;
  let start = from;
  while (true) {
    const newline = text.indexOf("\n", start);
    // The last line is unfinished: nothing is decided from it.
    if (newline < 0) return end;
    const line = text.slice(start, newline);
    if (fence) {
      if (closes(line, fence)) {
        fence = undefined;
        after = true;
      }
    } else {
      const first = line[0];
      if (after && first !== undefined && first !== " " && first !== "\t" && !LIST_ITEM.test(line)) end = start;
      const open = FENCE.exec(line);
      if (open) {
        fence = { char: open[1]![0]!, length: open[1]!.length };
        after = false;
      } else after = line.trim() === "";
    }
    start = newline + 1;
  }
}
