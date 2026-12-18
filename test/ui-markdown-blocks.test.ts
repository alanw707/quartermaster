import { expect, test } from "bun:test";
import MarkdownIt from "markdown-it";
import { settledBlockEnd } from "../ui/state/streaming-markdown.ts";

/**
 * The streaming reply draws its settled blocks once (ui/components/markdown.tsx):
 * text before `settledBlockEnd` rendered by itself must draw as it does within
 * the whole reply, and the scan must resume from where it ended.
 */
const md = new MarkdownIt({ html: false, linkify: true });

const REPLY = [
  "# Plan",
  "",
  "First a paragraph",
  "that runs on.",
  "",
  "- one",
  "- two",
  "",
  "  still two",
  "",
  "- three",
  "",
  "```ts",
  "const a = 1;",
  "",
  "const b = 2;",
  "```",
  "After the fence.",
  "",
  "> quoted",
  "",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  "1. first",
  "",
  "2. second",
  "",
  "    indented code",
  "",
  "Done.",
  "",
].join("\n");

test("the settled part of every prefix draws as it does in the whole reply, and the scan resumes", () => {
  let from = 0;
  for (let end = 0; end <= REPLY.length; end++) {
    const text = REPLY.slice(0, end);
    const cut = settledBlockEnd(text, from);
    expect(cut).toBeGreaterThanOrEqual(from);
    // Scanning from the start finds the same place.
    expect(settledBlockEnd(text)).toBe(cut);
    // Blocks before the cut, rendered apart, then the rest: the same as the whole.
    if (cut > 0) expect(md.render(text.slice(0, cut)) + md.render(text.slice(cut))).toBe(md.render(text));
    from = cut;
  }
  expect(from).toBe(REPLY.indexOf("Done."));
});

test("no block is settled inside a fence, a list or an unfinished line", () => {
  expect(settledBlockEnd("Intro\n\n```\na\n\nb")).toBe(7);
  expect(settledBlockEnd("- a\n\n- b\n\n  c\n")).toBe(0);
  expect(settledBlockEnd("Intro\n\nNext")).toBe(0);
  expect(settledBlockEnd("Intro\n\nNext\n")).toBe(7);
  expect(settledBlockEnd("Intro\n\n    code\n")).toBe(0);
});
