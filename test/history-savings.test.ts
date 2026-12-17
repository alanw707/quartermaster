import { expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { historyRead } from "../src/serve/history.ts";
import { recordRevision } from "../src/sessions.ts";

test("queued session savings include the reply appended before the worker reads", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-history-savings-"));
  try {
    const path = join(dir, "session.jsonl");
    writeFileSync(path, JSON.stringify({ type: "request", seq: 1, index: 1 }) + "\n");
    const revision = recordRevision(path);
    appendFileSync(path, JSON.stringify({ type: "assistant_message", seq: 2,
      message: { usage: { input: 134000, output: 10 } } }) + "\n");
    const expected = { requests: 1, usage: { requests: 1, input: 134000 } };
    expect(await historyRead({ mode: "savings", path, revision: recordRevision(path) })).toMatchObject(expected);
    expect(await historyRead({ mode: "savings", path, revision })).toMatchObject(expected);
    expect(await historyRead({ mode: "savings", path, revision, number: 1 })).toBeDefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
