import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOutputStore } from "../src/context/output-store.ts";
import { withCappedLimit } from "../src/eval/replay-estimates.ts";
import { replay } from "../src/context/replay.ts";
import type { SessionEvent } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { recordFixtureSession } from "./fixtures/records/writer.ts";
import { sandbox, type Sandbox } from "./harness.ts";

// Milestone seven, ticket 02: a recorded session replayed with other preview rules, from its
// record and stored outputs alone. The fixture is recorded once for the file.

const KEY = "sk-ant-test-0000-not-a-real-key";

let fake: FakeProvider;
let box: Sandbox;
let sessionId: string;
let events: SessionEvent[];
let store: FileOutputStore;
let scratch: string;

beforeAll(async () => {
  fake = startFakeProvider();
  box = sandbox();
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  sessionId = await recordFixtureSession(box, fake, env);
  events = box.records()[0]!;
  store = new FileOutputStore(join(box.home, "sessions", `${sessionId}.outputs`));
  scratch = mkdtempSync(join(tmpdir(), "qm-replay-"));
}, 60_000);

afterAll(async () => {
  await fake.stop();
  box.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

/** How many more characters the model sees of every result in full than it was sent: what was cut, less the cut notices. */
function cutChars(): number {
  return events
    .filter((event) => event.type === "tool_result")
    .reduce((sum, event) => {
      const message = event.message as any;
      return sum + message.details.shown.chars - message.content.map((c: any) => c.text ?? "").join("").length;
    }, 0);
}

test("evaluation overrides the recorded context cap instead of applying both", () => {
  const start = { seq: 0, time: "", type: "session_start", contextLimit: { tokens: 272000 }, settings: { contextCap: 0.9 } };
  const capped = withCappedLimit([start], 0.1);
  const policy = { contextShare: 0.3, keep: 4 };
  expect(replay(capped, store, { masking: policy }).masking!.limit).toBe(27200);
  expect(replay(capped, store, { summarising: policy }).summaries!.limit).toBe(27200);
  expect(replay([start], store, { masking: policy }).masking!.limit).toBe(244800);
});

test("replayed with its recorded rules, the fixture sends what it sent, and every request and result verifies", () => {
  const result = replay(events, store);
  expect(result.recordedRules).toEqual(["slice", "outline", "preview"]);
  expect(result.results).toEqual({ replayed: 5, missing: 0 });
  expect(result.requests.length).toBe(6);
  expect(result.total.tokens).toBe(result.total.recordedTokens);
  expect(result.verification).toEqual({ requestFailures: [], notReproduced: [] });
});

test("with the rules off, each later request carries the characters they left out", () => {
  expect(cutChars()).toBeGreaterThan(10_000);
  const result = replay(events, store, { preview: [] });
  // The read of big.ts is cut in request 2's view; every request from 2 on carries the difference.
  const [first, second] = result.requests;
  expect(first!.tokens).toBe(first!.recordedTokens);
  expect(second!.tokens - second!.recordedTokens).toBeGreaterThan(0);
  const last = result.requests.at(-1)!;
  expect(Math.abs(last.tokens - last.recordedTokens - cutChars() / 4)).toBeLessThanOrEqual(1);
  expect(result.total.tokens).toBeGreaterThan(result.total.recordedTokens);
});

test("a record whose outputs are gone replays as recorded, and says what it could not measure", () => {
  const result = replay(events, new FileOutputStore(join(scratch, "none")));
  expect(result.results).toEqual({ replayed: 0, missing: 5 });
  expect(replay(events, new FileOutputStore(join(scratch, "none")), { preview: [] }).total.tokens).toBe(result.total.recordedTokens);
  expect(result.verification.requestFailures).toEqual([]);
});

test("the store moved elsewhere still reproduces every result, by the path the model was given", () => {
  const moved = join(scratch, "moved.outputs");
  cpSync(store.dir, moved, { recursive: true });
  const result = replay(events, new FileOutputStore(moved));
  expect(result.results).toEqual({ replayed: 5, missing: 0 });
  expect(result.verification.notReproduced).toEqual([]);
});

test("the old cap against the new rule: both ends shown for about the same tokens", () => {
  const cap = replay(events, store, { preview: ["cap"] });
  // Within a few percent: the rule spends the cap on both ends, and its notice is a little longer.
  expect(Math.abs(cap.total.tokens - cap.total.recordedTokens) / cap.total.recordedTokens).toBeLessThan(0.05);
  // What the cap could not do: the failing build's error reached the model.
  const build = events.filter((event) => event.type === "tool_result").map((event) => event.message as any)[1];
  expect(build.content[0].text).toContain("error TS2304: Cannot find name foo.");
  expect(build.details.shown.reason).toContain("failed, so more of the end");
});

test("a stored output that no longer gives the recorded result is caught", () => {
  const copy = join(scratch, "changed.outputs");
  cpSync(store.dir, copy, { recursive: true });
  const read = events.find((event) => event.type === "tool_result" && (event.message as any).details.cut)!;
  const sha = (read.message as any).details.shown.sha256;
  writeFileSync(join(copy, `${sha}.txt`), "something else entirely");
  const result = replay(events, new FileOutputStore(copy));
  expect(result.verification.notReproduced).toEqual([(read.message as any).toolCallId]);
});

test("qm replay prints both figures and the verification; a tampered record exits 2", async () => {
  const off = await box.run(["replay", sessionId.slice(0, 20), "--off", "preview", "--off", "outline"]);
  expect(off.code).toBe(0);
  expect(off.stdout).toContain(`Session ${sessionId}: 6 requests, 5 tool results.`);
  expect(off.stdout).toMatch(/recorded rules \(slice, outline, preview\): ≈ [\d.]+k tokens sent in all/);
  expect(off.stdout).toMatch(/replayed rules \(slice\): ≈ [\d.]+k tokens, \+[\d.]+k \(\+\d+%\)/);
  expect(off.stdout).toContain("Verified: every request rebuilds byte for byte from the record, and the recorded rules reproduce every stored tool result.");

  expect((await box.run(["replay", sessionId, "--only", "nope"])).stderr).toContain('no preview rule "nope"');

  // A tool result's text changed in the record after the fact.
  const path = join(box.home, "sessions", `${sessionId}.jsonl`);
  const original = readFileSync(path, "utf8");
  try {
    writeFileSync(path, original.replace("the a notes", "the A notes"));
    const tampered = await box.run(["replay", sessionId]);
    expect(tampered.code).toBe(2);
    expect(tampered.stderr).toContain("does not verify");
  } finally {
    writeFileSync(path, original);
  }
}, 30_000);
