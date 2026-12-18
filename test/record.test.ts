import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendToIdleRecord, newSessionId, readEvents, readRecord, SessionRecord, type SessionEvent } from "../src/record.ts";

let home: string;
const saved = process.env.QM_HOME;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "qm-record-"));
  process.env.QM_HOME = home;
});
afterAll(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

test("an event a watcher appends is heard by every watcher after the event that caused it, in file order", () => {
  const record = new SessionRecord(newSessionId());
  const heard: Record<string, string[]> = { first: [], causing: [], last: [] };
  record.watch((event) => heard.first!.push(event.type));
  record.watch((event) => {
    heard.causing!.push(event.type);
    // The budget's watcher settles a reservation from inside the notice of a failed request.
    if (event.type === "request_failed") record.append("budget_settled");
    if (event.type === "budget_settled") record.append("after_settled");
  });
  record.watch((event) => heard.last!.push(event.type));

  const failed = record.append("request_failed");
  record.append("turn_end");

  const order = ["request_failed", "budget_settled", "after_settled", "turn_end"];
  expect(heard).toEqual({ first: order, causing: order, last: order });
  expect(readEvents(record.path).map((event) => event.type)).toEqual(order);
  expect(readEvents(record.path).map((event) => event.seq)).toEqual([0, 1, 2, 3]);
  // The append still returns with its line in the file and its own number.
  expect(failed.seq).toBe(0);
});

test("a watcher that throws does not keep the others from hearing, and its error reaches the append", () => {
  const record = new SessionRecord(newSessionId());
  const heard: string[] = [];
  record.watch((event) => {
    if (event.type === "boom") throw new Error("watcher failed");
  });
  record.watch((event) => heard.push(event.type));
  expect(() => record.append("boom")).toThrow("watcher failed");
  record.append("next");
  expect(heard).toEqual(["boom", "next"]);
});

test("readRecord reads a record in pieces: lines across a megabyte boundary, a split UTF-8 character and a torn last line", () => {
  const path = join(home, "chunked.jsonl");
  const big = "é".repeat(700_000); // 1.4 MB of two-byte characters: lines straddle every read
  const events: SessionEvent[] = [0, 1, 2].map((seq) => ({ seq, time: "t", type: "block", value: big + seq }));
  writeFileSync(path, events.map((event) => JSON.stringify(event)).join("\n") + "\n" + '{"seq":3,"ti');
  let notice = "";
  const read = readRecord(path, (text) => {
    notice = text;
  });
  expect(read).toEqual(events);
  expect(notice).toContain("incomplete");
});

test("an idle record is appended to by the session id in its first line", async () => {
  const id = newSessionId();
  const record = new SessionRecord(id);
  record.append("session_start", { sessionId: id });
  record.append("session_end");
  const event = await appendToIdleRecord(record.path, "restored", { files: 1 });
  expect(event.seq).toBe(2);
  expect(readEvents(record.path).map((e) => e.type)).toEqual(["session_start", "session_end", "restored"]);
});
