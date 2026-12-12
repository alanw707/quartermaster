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
  expect(shown.details).toEqual({ ...(before.details as object), shown: { rule: "cap", reason: "over the cap of 200 characters", sha256: sha256Of(long), chars: 500 } });
  expect(store.get(sha256Of(long))).toBe(long);
});

test("a result within the cap is sent whole, and still stored and recorded", () => {
  const store = new FileOutputStore(join(scratch, "s.outputs"));
  const shown = preview({ content: [text("short")], details: undefined, isError: false }, { toolName: "read", args: {}, cap: 200, rules: ["cap"], store });
  expect(shown.content).toEqual([text("short")]);
  expect(shown.details).toEqual({ shown: { rule: "whole", reason: "within every rule's limits", sha256: sha256Of("short"), chars: 5 } });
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
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--tool-output-cap", "200"];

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

test("a real session: the full output is in the session's outputs folder, the record says so, and the model got the capped text", async () => {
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

    const events = box.records()[0]! as any[];
    const start = events.find((event) => event.type === "session_start");
    expect(start.previewRules).toEqual(["cap"]);
    const recorded = events.find((event) => event.type === "tool_result").message;
    expect(recorded.details.shown).toMatchObject({ rule: "cap", chars: long.length });
    expect(recorded.details.cut).toEqual({ totalChars: long.length, keptChars: 200 });

    const outputs = join(box.home, "sessions", `${start.sessionId}.outputs`);
    expect(readFileSync(join(outputs, `${recorded.details.shown.sha256}.txt`), "utf8")).toBe(long);
    expect(firstToolResult(fake.requests[1]!)).toBe(recorded.content.map((c: any) => c.text).join(""));
    expect(firstToolResult(fake.requests[1]!)).toContain("Output cut: this is the first 200 of");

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
