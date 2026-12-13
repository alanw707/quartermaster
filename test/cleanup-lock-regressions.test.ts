import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Session } from "../src/runner.ts";
import { LiveSession, type StreamEvent } from "../src/serve/live-sessions.ts";

test("a failing subscriber cannot prevent session close or delivery to another subscriber", async () => {
  const events: StreamEvent[] = [];
  let forgotten = 0;
  const session = { record: { sessionId: "test", path: "test.jsonl", watch() {} }, skillNotices: [], extensions: { dialogs: { end() {} }, events: { handles: () => false } }, end() {} } as unknown as Session;
  const live = new LiveSession(() => ({ session, provider: "anthropic", model: "test", cwd: ".", permissionLevel: "ask" }), {
    forget() { forgotten++; },
    async continueFrom() { throw new Error("unexpected continuation"); },
    changed() {},
    modelChanged() {},
  });
  live.subscribe(() => { throw new Error("broken listener"); });
  live.subscribe((event) => events.push(event));
  await live.end("app_closed");
  expect(events).toEqual([{ type: "session_ended", reason: "app_closed" }]);
  expect(forgotten).toBe(1);
});

test("an old lock is not stolen from a potentially live owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qm-lock-"));
  const file = join(dir, "data");
  const lock = `${file}.lock`;
  writeFileSync(lock, "owner");
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  const child = Bun.spawn([process.execPath, "-e", `import { withFileLock } from "./src/file-update.ts"; withFileLock(process.argv[1], () => {});`, file], { stdout: "ignore", stderr: "ignore" });
  try {
    await Bun.sleep(500);
    expect(existsSync(lock)).toBe(true);
    expect(child.exitCode).toBeNull();
  } finally {
    child.kill();
    await child.exited;
    rmSync(dir, { recursive: true, force: true });
  }
});
