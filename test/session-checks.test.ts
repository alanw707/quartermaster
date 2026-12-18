/** A session's checks (session-checks.ts) without a session: when the baseline is due, and what refuses a run. */
import { expect, test } from "bun:test";
import { DEFAULT_SETTINGS, type LoadedSettings } from "../src/settings.ts";
import { SessionChecks, type ChecksContext } from "../src/session-checks.ts";

const required = { name: "unit", command: "bun test", required: true } as never;

function checks(earlier: never[] | undefined, access?: "read" | "write", over: Partial<ChecksContext> = {}) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.checks = { ...settings.checks, baseline: true, list: [required] };
  const ctx = { settings: { settings } as LoadedSettings, ended: () => false, turnRunning: () => false, ...over } as ChecksContext;
  return new SessionChecks(ctx, earlier, access, (message) => new Error(`refused: ${message}`));
}

test("a new session's baseline is due when it has a required check; not a read-only worker's, nor a continued session's", () => {
  expect(checks(undefined).baselinePending).toBe(true);
  expect(checks(undefined, "read").baselinePending).toBe(false);
  expect(checks([]).baselinePending).toBe(false);
});

test("nothing to interrupt between runs; a run is refused while a turn runs or once the session has ended", async () => {
  expect(checks(undefined).interrupt()).toBe("idle");
  await expect(checks(undefined, undefined, { turnRunning: () => true }).run()).rejects.toThrow("refused: a turn or checks are running");
  await expect(checks(undefined, undefined, { ended: () => true }).run()).rejects.toThrow("the session has ended");
});
