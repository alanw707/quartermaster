import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startedFromHandoffOf } from "../src/handoff.ts";
import { SessionRecord } from "../src/record.ts";

/**
 * The session started from a Handoff, as this process knows it (sessions.ts
 * `handoffSuccessor`): a record started since, here or in another process, is
 * found by reading only its start; one moved away is forgotten; and the direct
 * scan a start relies on agrees.
 */

let home: string;
const saved = process.env.QM_HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "qm-successor-"));
  process.env.QM_HOME = home;
});
afterEach(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

const session = (id: string, from?: string) => {
  const record = new SessionRecord(id);
  record.append("session_start", { sessionId: id, cwd: home });
  if (from) record.append("started_from", { sessionId: from, text: "## Goal" });
  return record;
};

test("a successor is found once its record exists, and forgotten once it is gone", () => {
  session("20260101-000000-aaaaaa");
  session("20260101-000001-bbbbbb");
  expect(startedFromHandoffOf("20260101-000000-aaaaaa", true)).toBeUndefined();
  // Started since, as another process would start it: only the new record's start is read.
  const next = session("20260101-000002-cccccc", "20260101-000000-aaaaaa");
  expect(startedFromHandoffOf("20260101-000000-aaaaaa", true)).toBe("20260101-000002-cccccc");
  expect(startedFromHandoffOf("20260101-000000-aaaaaa")).toBe("20260101-000002-cccccc");
  rmSync(next.path);
  expect(startedFromHandoffOf("20260101-000000-aaaaaa", true)).toBeUndefined();
  expect(startedFromHandoffOf("20260101-000000-aaaaaa")).toBeUndefined();
});

test("a record caught with only its first line is read again", () => {
  const record = new SessionRecord("20260101-000003-dddddd");
  record.append("session_start", { sessionId: "20260101-000003-dddddd", cwd: home });
  expect(startedFromHandoffOf("20260101-000000-aaaaaa", true)).toBeUndefined();
  record.append("started_from", { sessionId: "20260101-000000-aaaaaa", text: "## Goal" });
  expect(startedFromHandoffOf("20260101-000000-aaaaaa", true)).toBe("20260101-000003-dddddd");
});
