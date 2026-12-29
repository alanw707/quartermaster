import { expect, test } from "bun:test";
import MarkdownIt from "markdown-it";
import { revealLength, settledMarkdown } from "../ui/state/streaming-markdown.ts";

/**
 * Milestone six: no raw Markdown while a reply streams. Every prefix of a reply,
 * as it could arrive, is drawn through markdown-it as the page draws it, and
 * must show no stray table pipe, fence or bare block marker.
 */

const md = new MarkdownIt({ html: false });

const TABLE = "Compared:\n\n| Behaviour | Economy | Notes |\n|---|:---:|---|\n| Streams | Low | ok |\n| Waits | High | slow |\n\nThat is all.";
const LIST = "Steps:\n\n1. Read the file\n2. Change it\n\n- one\n- two\n\n## Next\n\nDone.";
const FENCES = "Here:\n\n````markdown\nSome doc\n\n```text\ninner\n```\n\nafter\n````\n\nAnd:\n\n~~~\n```ts\nlet a = 1;\n```\n~~~\n\nDone.";
const QUOTE = "> quoted line\n> more\n\nText with `code` and **bold**.";

/** What a reader would call raw Markdown in the drawn HTML. */
function raw(html: string): string | undefined {
  // Text outside code: drop every <pre>…</pre> and <code>…</code>.
  const prose = html.replace(/<pre>[\s\S]*?<\/pre>/g, "").replace(/<code>[\s\S]*?<\/code>/g, "");
  if (/<p>[^<]*\|/.test(prose)) return "a table row drawn as a paragraph";
  if (/```|~~~/.test(prose)) return "a fence drawn as text";
  if (/<(li|h\d)>\s*<\/\1>/.test(prose)) return "an empty list item or heading";
  if (/<p>\s*(#|[-*+]|\d+\.|>)\s*<\/p>/.test(prose)) return "a bare block marker";
  return undefined;
}

for (const [name, reply] of Object.entries({ TABLE, LIST, FENCES, QUOTE })) {
  test(`every prefix of the ${name.toLowerCase()} reply draws no raw Markdown`, () => {
    for (let end = 1; end <= reply.length; end++) {
      const html = md.render(settledMarkdown(reply.slice(0, end)));
      const found = raw(html);
      if (found) throw new Error(`${found} after ${end} characters:\n${JSON.stringify(reply.slice(0, end))}\n${html}`);
    }
  });
}

test("the whole reply, once finished, is drawn whole", () => {
  for (const reply of [TABLE, LIST, FENCES, QUOTE]) expect(settledMarkdown(reply + "\n")).toBe(reply + "\n");
});

test("a table shows once its delimiter row has arrived, not before", () => {
  expect(settledMarkdown("Intro\n\n| a | b |\n")).toBe("Intro\n");
  expect(settledMarkdown("Intro\n\n| a | b |\n|---|-")).toBe("Intro\n");
  expect(settledMarkdown("Intro\n\n| a | b |\n|---|---|\n")).toBe("Intro\n\n| a | b |\n|---|---|\n");
});

test("an open code fence is drawn as code while it streams", () => {
  const text = "Code:\n\n```ts\nconst a = 1;\n| not a table";
  expect(settledMarkdown(text)).toBe(text);
});

test("smooth reveal paces bursts without splitting graphemes or delaying large pastes", () => {
  expect(revealLength("Hello world")).toBe(2);
  expect(revealLength("a👩🏽‍💻b")).toBe("a👩🏽‍💻".length);
  expect(revealLength("ab\u0301c")).toBe(3);
  expect(revealLength("x".repeat(3000))).toBe(128);
  const burst = "- **Status**: ready for review.\n".repeat(3);
  expect(revealLength(burst)).toBe(Math.ceil(burst.length / 6));
  expect(revealLength(burst, 1)).toBe(burst.length);
});

test("a partial closing fence never adds a temporary line to streaming code", () => {
  for (const marker of ["```", "~~~", "````"]) {
    const code = `${marker}ts\nlet foo = 1;\n`;
    const rendered = md.render(code + marker);
    for (let n = 1; n <= marker.length; n++) {
      expect(md.render(settledMarkdown(code + marker.slice(0, n)))).toBe(rendered);
    }
    expect(settledMarkdown(code + "  " + marker[0])).toBe(code);
    // A different marker or a completed short run belongs to the code.
    for (const line of ["~~value", "``x", marker.slice(1) + "\n", "    " + marker[0]]) {
      expect(settledMarkdown(code + line)).toBe(code + line);
    }
  }
});
