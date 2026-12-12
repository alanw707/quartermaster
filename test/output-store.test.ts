import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOutputStore, sha256Of } from "../src/context/output-store.ts";
import { preview } from "../src/context/preview.ts";
import { capResult } from "../src/tools/cap.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

// Milestone seven, ticket 01: every result's full text is kept in the Output Store, and the
// preview rules choose what the model sees. The rule `cap` is the old cap, unchanged.

const text = (t: string) => ({ type: "text" as const, text: t });

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "qm-outputs-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

test("the store keeps a text once under its SHA-256, and knows nothing it was not given", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  const first = store.put("hello");
  const again = store.put("hello");
  expect(first).toEqual(again);
  expect(first.sha256).toBe(sha256Of("hello"));
  expect(readdirSync(store.dir)).toEqual([`${first.sha256}.txt`]);
  expect(store.get(first.sha256)).toBe("hello");
  expect(store.get("0".repeat(64))).toBeUndefined();
  expect(store.get("../../etc/passwd")).toBeUndefined();
});

test("the cap rule shows the model exactly what the cap always did, and records where the whole is", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  const long = "z".repeat(500);
  const shown = preview({ content: [text(long)], details: { exitCode: 0 }, isError: false }, { toolName: "shell", args: {}, cap: 200, rules: ["cap"], store });
  const before = capResult({ content: [text(long)], details: { exitCode: 0 } }, 200)!;
  expect(shown.content).toEqual(before.content);
  expect(shown.details).toEqual({ ...(before.details as object), shown: { rule: "cap", reason: "over the cap of 200 characters", sha256: sha256Of(long), chars: 500, path: store.pathOf(sha256Of(long)) } });
  expect(store.get(sha256Of(long))).toBe(long);
});

test("a result within the cap is sent whole, and still stored and recorded", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  const shown = preview({ content: [text("short")], details: undefined, isError: false }, { toolName: "read", args: {}, cap: 200, rules: ["cap"], store });
  expect(shown.content).toEqual([text("short")]);
  expect(shown.details).toEqual({ shown: { rule: "whole", reason: "within every rule's limits", sha256: sha256Of("short"), chars: 5, path: store.pathOf(sha256Of("short")) } });
});

test("a result with no text, an image, is left alone and nothing is stored", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
  expect(preview({ content: [image], details: { a: 1 }, isError: false }, { toolName: "read", args: {}, cap: 10, rules: ["cap"], store })).toEqual({ content: [image], details: { a: 1 } });
  expect(existsSync(store.dir)).toBe(false);
});

test("a session naming a rule there is none of stops, rather than sending something unchosen", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  expect(() => preview({ content: [text("x")], details: {}, isError: false }, { toolName: "read", args: {}, cap: 10, rules: ["nope"], store })).toThrow('no preview rule "nope"');
});

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--tool-output-cap", "600"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

/** The text of the first tool result the model was sent in a request. */
function firstToolResult(request: { json: any }): string {
  for (const message of request.json.messages) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === "tool_result") return typeof block.content === "string" ? block.content : block.content.map((c: any) => c.text ?? "").join("");
    }
  }
  throw new Error("no tool result in the request");
}

test("a real session: the full output is in the session's outputs folder, the record says so, and the model can read it back", async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  try {
    await box.run(["login", "anthropic"], KEY + "\n");
    const long = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    writeFileSync(join(box.work, "big.txt"), long);
    fake.script({ chunks: [], toolUse: { name: "read", input: { path: "big.txt" } } }, { chunks: ["Read it."] });

    const result = await box.run(RUN, "read big.txt\n", env);
    expect(result.code).toBe(0);

    // Continued, the model searches the stored output it was pointed to, then tries to write there.
    const id = String(box.records()[0]!.find((event) => event.type === "session_start")!.sessionId);
    const stored = join(box.home, "sessions", `${id}.outputs`, `${sha256Of(long)}.txt`);
    fake.script(
      { chunks: [], toolUse: { name: "grep", input: { pattern: "line 100$", path: stored } } },
      { chunks: [], toolUse: { name: "write", input: { path: stored, content: "changed" } } },
      { chunks: ["Searched it."] },
    );
    const continued = await box.run(["run", "--continue", id], "find line 100\ny\n", env);
    expect(continued.code).toBe(0);

    const events = box.records()[0]! as any[];
    const start = events.find((event) => event.type === "session_start");
    expect(start.previewRules).toEqual(["preview"]);
    const recorded = events.find((event) => event.type === "tool_result").message;
    expect(recorded.details.shown).toMatchObject({ rule: "preview", chars: long.length });
    expect(recorded.details.cut.totalChars).toBe(long.length);

    const outputs = join(box.home, "sessions", `${start.sessionId}.outputs`);
    expect(readFileSync(join(outputs, `${recorded.details.shown.sha256}.txt`), "utf8")).toBe(long);
    expect(firstToolResult(fake.requests[1]!)).toBe(recorded.content.map((c: any) => c.text).join(""));
    const sent = firstToolResult(fake.requests[1]!);
    expect(sent.startsWith("line 0\nline 1\n")).toBe(true);
    expect(sent).toContain("line 199\n\n[Output shortened: this is its start and its end; it has 1,689 characters in 200 lines.");
    expect(sent).toContain(`The whole output is in ${join(outputs, recorded.details.shown.sha256)}.txt`);

    // The stored output is searched without a prompt, and cannot be written.
    const results = events.filter((event) => event.type === "tool_result").map((event) => event.message);
    expect(results[1].isError).toBe(false);
    expect(results[1].content[0].text).toContain("line 100");
    expect(results[2].isError).toBe(true);
    expect(results[2].content[0].text).toContain("outside the session's folder");
    expect(readFileSync(join(outputs, `${recorded.details.shown.sha256}.txt`), "utf8")).toBe(long);

    // Deleted, its outputs go to the trash beside its record.
    const deleted = await box.run(["sessions", "delete", start.sessionId]);
    expect(deleted.code).toBe(0);
    expect(existsSync(outputs)).toBe(false);
    expect(existsSync(join(box.home, "trash", "sessions", `${start.sessionId}.outputs`, `${recorded.details.shown.sha256}.txt`))).toBe(true);
  } finally {
    await fake.stop();
    box.cleanup();
  }
}, 30_000);

// Ticket 03: over the cap, the model gets the start and the end, and the path to the whole.

test("a failed build over the cap: the model sees the error at its end, and where the whole output is", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  const log = "Exit code: 1\n" + Array.from({ length: 5000 }, (_, i) => `compiling module ${i}`).join("\n") + "\nerror TS2304: Cannot find name 'foo'.\n";
  expect(log.length).toBeGreaterThan(100_000);
  const shown = preview({ content: [text(log)], details: { exitCode: 1 }, isError: false }, { toolName: "shell", args: {}, cap: 4000, rules: ["preview"], store });
  const sent = (shown.content[0] as { text: string }).text;
  expect(sent.startsWith("Exit code: 1\ncompiling module 0\n")).toBe(true);
  expect(sent).toContain("error TS2304: Cannot find name 'foo'.");
  expect(sent).toContain(`The whole output is in ${store.pathOf(sha256Of(log))}: search it with grep, or read it.]`);
  expect(sent).toContain(`it has ${log.length.toLocaleString("en-US")} characters in 5,002 lines`);
  // A failed result keeps 20 lines of its start and 80 of its end.
  expect(sent.split("\n").filter((line) => line.startsWith("compiling module")).length).toBe(19 + 79);
  expect((shown.details as any).shown).toMatchObject({ rule: "preview", reason: "over the cap of 4000 characters; failed, so more of the end" });
  // The two ends are within the cap; only the notices come on top.
  expect((shown.details as any).cut.keptChars).toBeLessThanOrEqual(4000);
  expect(store.get(sha256Of(log))).toBe(log);
});

test("a successful long output keeps as much of its start as of its end, and one huge line is cut by characters", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  const lines = Array.from({ length: 1000 }, (_, i) => `row ${i}`).join("\n");
  const even = preview({ content: [text(lines)], details: { exitCode: 0 }, isError: false }, { toolName: "shell", args: {}, cap: 2000, rules: ["preview"], store });
  const sent = (even.content[0] as { text: string }).text;
  expect(sent.split("\n").filter((line) => line.startsWith("row ")).length).toBe(80);
  expect(sent).toContain("row 39\n[... ");
  expect(sent).toContain(" not shown ...]\nrow 960\n");

  const one = "z".repeat(5000);
  const cut = preview({ content: [text(one)], details: {}, isError: false }, { toolName: "read", args: {}, cap: 200, rules: ["preview"], store });
  expect((cut.details as any).cut).toEqual({ totalChars: 5000, keptChars: 200 });
  expect((cut.content[0] as { text: string }).text).not.toContain("z".repeat(101));
});

test("within the cap, the preview rule changes nothing", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  const shown = preview({ content: [text("short")], details: undefined, isError: false }, { toolName: "read", args: {}, cap: 200, rules: ["preview"], store });
  expect(shown.content).toEqual([text("short")]);
  expect((shown.details as any).shown.rule).toBe("whole");
});
