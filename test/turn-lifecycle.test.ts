/**
 * A turn that throws (a provider layer or extension failing outside the loop's own error handling) still ends:
 * no turn is left running, so the model can be switched, the checks run and the next turn start.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import { connect, type Connection } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId } from "../src/record.ts";

let root: string;
const sessions: Session[] = [];
const saved = { home: process.env.QM_HOME };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "qm-turn-lifecycle-"));
  mkdirSync(join(root, "work"));
  process.env.QM_HOME = join(root, "home");
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
});

afterEach(() => {
  for (const s of sessions.splice(0)) if (!s.ended) s.end("user_exit");
  process.env.QM_HOME = saved.home;
  if (saved.home === undefined) delete process.env.QM_HOME;
  rmSync(root, { recursive: true, force: true });
});

test("a turn that throws leaves no turn running: the model can be switched and the checks run", async () => {
  const real = await connect("anthropic", "claude-sonnet-4-5");
  let failing = true;
  const connection: Connection = {
    ...real,
    watch: (...args: Parameters<Connection["watch"]>) => {
      const watched = real.watch(...args);
      return { settled: () => watched.settled(), within: <T>(work: () => T): T => { if (failing) throw new Error("the provider layer broke"); return watched.within(work); } };
    },
  };
  const s = new Session({ connection, cwd: join(root, "work"), permissionLevel: "yolo", onEvent: () => {}, extensions: noExtensions(newSessionId()) });
  sessions.push(s);
  await expect(s.turn("hi")).rejects.toThrow("the provider layer broke");
  expect(s.queue.open).toBe(false);
  expect(s.replyInProgress).toBe("");
  failing = false;
  expect(() => s.switchModel(connection)).not.toThrow();
  await expect(s.runChecks()).resolves.toBeDefined();
}, 30_000);
