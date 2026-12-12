import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOutputStore } from "../src/context/output-store.ts";
import { DEFAULT_PREVIEW_RULES, outlineOf, preview } from "../src/context/preview.ts";
import { linesOf } from "../src/tools/read.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox } from "./harness.ts";

/**
 * Milestone seven, ticket 06: `read` takes a range of lines, and a large file
 * read with no range comes back as an outline (the rule `outline`).
 */

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "qm-read-range-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const text = (t: string) => ({ type: "text" as const, text: t });
const textOfShown = (shown: { content: unknown[] }) => (shown.content[0] as { text: string }).text;

function show(file: string, args: Record<string, unknown>, cap: number, rules: readonly string[] = DEFAULT_PREVIEW_RULES) {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  return preview({ content: [text(file)], details: {}, isError: false }, { toolName: "read", args, cap, rules, store });
}

/** A TypeScript file of 5,000 lines: an exported function every 100 lines, a class every 1,000. */
function bigTypeScript(): string {
  const lines: string[] = [];
  for (let n = 1; n <= 5000; n++) {
    if (n % 1000 === 1) lines.push(`export class Part${(n - 1) / 1000} {`);
    else if (n % 100 === 1) lines.push(`export function step${(n - 1) / 100}(input: string): string {`);
    else lines.push(`  const value${n} = compute(${n}); // ${"x".repeat(20)}`);
  }
  return lines.join("\n") + "\n";
}

test("a range returns exactly those lines, each with its number, and says which they are", () => {
  const file = "one\ntwo\nthree\nfour\nfive\n";
  expect(linesOf(file, 2, 3)).toBe("2\ttwo\n3\tthree\n4\tfour\n[lines 2-4 of 5]");
  expect(linesOf(file, 4, undefined)).toBe("4\tfour\n5\tfive\n[lines 4-5 of 5]");
  expect(linesOf(file, undefined, 2)).toBe("1\tone\n2\ttwo\n[lines 1-2 of 5]");
  // Past the end: fewer lines, or none, and the file's length either way.
  expect(linesOf(file, 5, 10)).toBe("5\tfive\n[lines 5-5 of 5]");
  expect(linesOf(file, 9, 3)).toBe("[no lines: the file has 5]");
  // A file with no final newline has the same lines.
  expect(linesOf("one\ntwo", 2, 1)).toBe("2\ttwo\n[lines 2-2 of 2]");
});

test("a 5,000-line TypeScript file read with no range: the outline lists its exported functions and classes with their lines", () => {
  const file = bigTypeScript();
  const shown = show(file, { path: "src/big.ts" }, 30_000);
  const sent = textOfShown(shown);
  expect(sent.startsWith(`[Outline: src/big.ts has 5,000 lines, ${file.length.toLocaleString("en-US")} characters, too long to return whole.`)).toBe(true);
  expect(sent).toContain("\n1\texport class Part0 {\n");
  expect(sent).toContain("\n101\texport function step1(input: string): string {\n");
  expect(sent).toContain("\n4901\texport function step49(input: string): string {\n");
  expect(sent).not.toContain("compute(");
  expect(sent.endsWith("[Read a range with offset and limit, or search the file with grep.]")).toBe(true);
  expect((shown.details as any).shown.rule).toBe("outline");
  expect((shown.details as any).outline).toEqual({ declarations: 50, listed: 50 });
  // 50 lines of outline for a file of about 190,000 characters.
  expect(sent.length).toBeLessThan(3_000);
});

test("a file of many lines is outlined even within the cap; a small file is returned whole", () => {
  const long = Array.from({ length: 2500 }, (_, i) => (i % 500 === 0 ? `def f${i}():` : "    x")).join("\n");
  expect(long.length).toBeLessThan(30_000);
  expect((show(long, { path: "a.py" }, 30_000).details as any).shown.rule).toBe("outline");
  const small = "export function a() {}\n";
  expect(show(small, { path: "a.ts" }, 30_000).content).toEqual([text(small)]);
});

test("the outline finds the words several languages open a declaration with, and a Markdown file's headings", () => {
  const found = (source: string, path: string) => outlineOf(source, path).map((entry) => `${entry.line}:${entry.text.trim()}`);
  expect(found("import x from 'y';\ninterface A {\n  type: string;\n}\ntype B = A;\nexport const c = 1;\nasync function d() {}\nconst e = 2;\n", "a.ts")).toEqual([
    "2:interface A {",
    "5:type B = A;",
    "6:export const c = 1;",
    "7:async function d() {}",
  ]);
  // A class's methods, one level in; a call deeper in a body is not one.
  expect(found("export class R {\n  private readonly x = 1;\n  async run(input: string): Promise<void> {\n    if (input) {\n      setTimeout(() => {\n      });\n    }\n  }\n  static of<T>(\n    value: T,\n  ) {}\n}\n", "r.ts")).toEqual([
    "1:export class R {",
    "3:async run(input: string): Promise<void> {",
    "9:static of<T>(",
  ]);
  expect(found("class A:\n    def run(self):\n        pass\nasync def main():\n    pass\n", "a.py")).toEqual(["1:class A:", "2:def run(self):", "4:async def main():"]);
  expect(found("pub struct S;\nimpl S {\n    pub fn new() -> S { S }\n}\nfunc main() {\n", "a.rs")).toEqual(["1:pub struct S;", "2:impl S {", "3:pub fn new() -> S { S }", "5:func main() {"]);
  // In Markdown a line starting with # is a heading; elsewhere it is a comment.
  expect(found("# Title\ntext\n## Part\n#not a heading\n", "notes.md")).toEqual(["1:# Title", "3:## Part"]);
  expect(found("# a comment\nx = 1\n", "a.py")).toEqual([]);
});

test("a large file with nothing to outline is shown by its start and its end, and told how to read the rest", () => {
  const log = Array.from({ length: 3000 }, (_, i) => `entry ${i}`).join("\n");
  const shown = show(log, { path: "run.log" }, 2000);
  const sent = textOfShown(shown);
  expect(sent.startsWith("entry 0\nentry 1\n")).toBe(true);
  expect(sent).toContain("entry 2999\n\n[Too long to return whole: run.log has 3,000 lines,");
  expect(sent).toContain("Read a range with offset and limit, or search the file with grep.]");
  expect((shown.details as any).shown.rule).toBe("outline");
});

test("an outline longer than the cap lists what fits and counts the rest", () => {
  const file = Array.from({ length: 4000 }, (_, i) => `export function f${i}() {}`).join("\n");
  const shown = show(file, { path: "many.ts" }, 2000);
  const sent = textOfShown(shown);
  const { declarations, listed } = (shown.details as any).outline;
  expect(declarations).toBe(4000);
  expect(listed).toBeLessThan(120);
  expect(sent).toContain(`[${(4000 - listed).toLocaleString("en-US")} more declarations not listed. Read a range`);
  expect(sent.length).toBeLessThan(2400);
});

test("a ranged read is never outlined; over the cap it is shortened, and told to ask for less", () => {
  const file = bigTypeScript();
  const within = linesOf(file, 100, 5);
  expect(show(within, { path: "src/big.ts", offset: 100, limit: 5 }, 30_000).content).toEqual([text(within)]);

  const wide = linesOf(file, 1, 3000);
  const shown = show(wide, { path: "src/big.ts", limit: 3000 }, 4000);
  const sent = textOfShown(shown);
  expect((shown.details as any).shown.rule).toBe("preview");
  expect(sent.startsWith("1\texport class Part0 {\n")).toBe(true);
  expect(sent).toContain("[Shortened: this is the start and the end of the 3,001 lines asked for,");
  expect(sent.endsWith("Read a smaller range with offset and limit.]")).toBe(true);
});

test("a failed read is left as it is", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  const long = "File not found: " + "x".repeat(100);
  const shown = preview({ content: [text(long)], details: {}, isError: true }, { toolName: "read", args: { path: "x" }, cap: 50, rules: ["outline"], store });
  expect(shown.content).toEqual([text(long)]);
});

const KEY = "sk-ant-test-0000-not-a-real-key";

function toolResults(request: { json: any }): string[] {
  const found: string[] = [];
  for (const message of request.json.messages) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === "tool_result") found.push(typeof block.content === "string" ? block.content : block.content.map((c: any) => c.text ?? "").join(""));
    }
  }
  return found;
}

test("a real session: read offers offset and limit; a large file comes back as an outline, then the range it points to", async () => {
  const fake = startFakeProvider();
  const box = sandbox();
  try {
    await box.run(["login", "anthropic"], KEY + "\n");
    writeFileSync(join(box.work, "big.ts"), bigTypeScript());
    fake.script(
      { chunks: [], toolUse: { name: "read", input: { path: "big.ts" } } },
      { chunks: [], toolUse: { name: "read", input: { path: "big.ts", offset: 101, limit: 2 } } },
      { chunks: ["Found it."] },
    );
    const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], "what does step1 do?\n", { QM_ANTHROPIC_BASE_URL: fake.url });
    expect(result.code).toBe(0);

    const read = fake.requests[0]!.json.tools.find((tool: any) => tool.name === "read");
    expect(Object.keys(read.input_schema.properties)).toEqual(["path", "offset", "limit"]);
    expect(read.input_schema.required).toEqual(["path"]);

    const [outline, range] = toolResults(fake.requests[2]!);
    expect(outline).toContain("[Outline: big.ts has 5,000 lines,");
    expect(outline).toContain("101\texport function step1(input: string): string {");
    expect(range).toBe(`101\texport function step1(input: string): string {\n102\t  const value102 = compute(102); // ${"x".repeat(20)}\n[lines 101-102 of 5000]`);

    const events = box.records()[0]! as any[];
    const results = events.filter((event) => event.type === "tool_result").map((event) => event.message.details.shown.rule);
    expect(results).toEqual(["outline", "whole"]);
  } finally {
    await fake.stop();
    box.cleanup();
  }
}, 30_000);
