import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRuleFile } from "../src/permission-rules.ts";
import { readRecord, readRecordAsync } from "../src/record.ts";
import type { Session } from "../src/runner.ts";
import { LiveSession, type StreamEvent } from "../src/serve/live-sessions.ts";

test("concurrent session shutdown shares the failure and still closes the stream", async () => {
  const failure = new Error("record write failed");
  let writes = 0;
  let forgotten = 0;
  const events: StreamEvent[] = [];
  const session = { record: { sessionId: "test", path: "test.jsonl", watch() {} }, skillNotices: [], extensions: { dialogs: { end() {} }, events: { handles: () => false } }, end() { writes++; throw failure; } } as unknown as Session;
  const live = new LiveSession(() => ({ session, provider: "anthropic", model: "test", cwd: ".", permissionLevel: "ask" }), {
    forget() { forgotten++; },
    async continueFrom() { throw new Error("unexpected continuation"); },
    changed() {},
    modelChanged() {},
  });
  live.subscribe((event) => events.push(event));
  const first = live.end("app_closed");
  expect(live.end("user_exit")).toBe(first);
  await expect(first).rejects.toBe(failure);
  expect(writes).toBe(1);
  expect(forgotten).toBe(1);
  expect(events).toEqual([{ type: "session_ended", reason: "app_closed" }]);
});

test("simultaneous processes preserve distinct permission rules", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-rules-"));
  const file = join(dir, "permissions.json");
  const child = `import { addRule } from "./src/permission-rules.ts";
    for (let i = 0; i < 20; i++) addRule(process.argv[1], { tool: "shell", prefix: process.argv[2] + i });`;
  try {
    const processes = ["first", "second"].map((prefix) => Bun.spawn([process.execPath, "-e", child, file, prefix], { stderr: "inherit" }));
    expect(await Promise.all(processes.map((process) => process.exited))).toEqual([0, 0]);
    expect(readRuleFile(file)).toHaveLength(40);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("chunked record reads match strict reads across UTF-8 boundaries and damaged lines", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-record-"));
  const file = join(dir, "record.jsonl");
  const line = JSON.stringify({ type: "test", text: "🧪".repeat(40_000) });
  try {
    writeFileSync(file, `${line}\n\n{\n\n`);
    const sync: string[] = [];
    const async: string[] = [];
    expect(await readRecordAsync(file, (text) => async.push(text))).toEqual(readRecord(file, (text) => sync.push(text)));
    expect(async).toEqual(sync);
    expect(async).toHaveLength(1);
    writeFileSync(file, `${line}\n\n{\n${line}\n`);
    await expect(readRecordAsync(file, () => {})).rejects.toMatchObject({ line: 3 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
