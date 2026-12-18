import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords, sandbox, type Sandbox } from "./harness.ts";
import { anthropicSession, mixedSession, responsesSession } from "./fixtures/records/request-bodies.ts";
import { continuesEarlier, rebuildRequest, REQUEST_CHAIN_LIMIT, RequestLog, RequestRebuilder, requestEvents, type SentRequest } from "../src/requests.ts";
import { readContinuationRecord, readEvents, type SessionEvent } from "../src/record.ts";
import { DEFAULT_SETTINGS } from "../src/settings.ts";

/**
 * Requests that continue the one before (ADR-0030): every reader rebuilds them,
 * a session writes the form by default (from 0.5.15), and a record written with
 * `record.requestDeltas: false` is byte for byte what it was before the form existed.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
const GOLDEN = join(import.meta.dir, "fixtures", "records", "request-log-golden.jsonl");

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.QM_RECORD_DELTA;
  delete process.env.QM_RECORD_DELTA;
});
afterEach(() => {
  if (saved === undefined) delete process.env.QM_RECORD_DELTA;
  else process.env.QM_RECORD_DELTA = saved;
});

/** The events and JSONL lines a request log writes for `requests`. */
function write(requests: SentRequest[], options?: { delta?: boolean }): { events: SessionEvent[]; text: string } {
  const events: SessionEvent[] = [];
  const lines: string[] = [];
  const record = {
    append(type: string, fields: Record<string, unknown>) {
      const event = { seq: events.length, type, ...fields } as SessionEvent;
      lines.push(JSON.stringify(event));
      events.push(JSON.parse(lines.at(-1)!));
    },
  } as any;
  const log = new RequestLog(record, [], options);
  for (const request of requests) log.write(request);
  return { events, text: lines.join("\n") + "\n" };
}

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

/** How many requests the chain each request's `messages`/`input` ends spans, by request number. */
function spans(events: SessionEvent[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const request of requestEvents(events)) {
    const body = request.body as Record<string, any>;
    const list = body && (body.messages ?? body.input);
    out.set(Number(request.index), list && !Array.isArray(list) && "$prev" in list ? out.get(list.$prev)! + 1 : 1);
  }
  return out;
}

test("with requestDeltas false a request log writes exactly what it wrote before continuations existed", () => {
  const golden = readFileSync(GOLDEN, "utf8");
  expect(write(mixedSession()).text).toBe(golden);
  expect(write(mixedSession(), { delta: false }).text).toBe(golden);
  process.env.QM_RECORD_DELTA = "0";
  expect(write(mixedSession(), { delta: true }).text).toBe(golden);
  // A session's default is on from 0.5.15 (ADR-0030); the log itself writes continuations only when told to.
  expect(DEFAULT_SETTINGS.record.requestDeltas).toBe(true);
  expect(golden).not.toContain("$prev");
});

test("QM_RECORD_DELTA=1 turns continuations on without the setting", () => {
  process.env.QM_RECORD_DELTA = "1";
  expect(write(anthropicSession(5)).text).toContain('"$prev":');
});

test("every request written as a continuation rebuilds to the bytes sent, as the full form does", () => {
  for (const requests of [mixedSession(), anthropicSession(120), responsesSession(60)]) {
    const plain = write(requests).events;
    const delta = write(requests, { delta: true }).events;
    // Only the request bodies differ: the same blocks, the same requests, the same hashes.
    expect(delta.filter((e) => e.type === "block")).toEqual(plain.filter((e) => e.type === "block"));
    expect(requestEvents(delta).map(({ body, ...rest }) => rest)).toEqual(requestEvents(plain).map(({ body, ...rest }) => rest));
    expect(requestEvents(delta).filter((e) => continuesEarlier(e.body)).length).toBeGreaterThan(requestEvents(delta).length / 2);

    const rebuilder = new RequestRebuilder();
    let walked = 0;
    for (const [i, request] of requestEvents(delta).entries()) {
      while (delta[walked]!.seq < request.seq) rebuilder.add(delta[walked++]!);
      const sent = requests[i]!;
      if (!sent.bytes) continue;
      const one = rebuildRequest(delta, Number(request.index));
      const full = rebuildRequest(plain, Number(request.index));
      expect(one.ok && decode(one.bytes)).toBe(decode(sent.bytes));
      expect(one.ok && one.hash).toBe(full.ok && full.hash);
      if (request.encoding !== "refs") continue;
      const fast = rebuilder.rebuild(request);
      expect(fast?.hash).toBe(one.ok ? one.hash : "");
      expect(fast?.body).toEqual(JSON.parse(decode(sent.bytes)));
    }
  }
});

test("a full list is written at least every REQUEST_CHAIN_LIMIT requests, so no chain is longer", () => {
  const { events } = write(anthropicSession(2 * REQUEST_CHAIN_LIMIT + 20, 50), { delta: true });
  const chain = spans(events);
  expect(Math.max(...chain.values())).toBe(REQUEST_CHAIN_LIMIT);
  // Request 2 holds its list whole (request 1's only message lost its cache marker). From there: a full list,
  // then continuations of it, 1, 2, …, 50, then a full list again.
  for (const [index, span] of chain) if (index > 2) expect(span).toBe((chain.get(index - 1)! % REQUEST_CHAIN_LIMIT) + 1);
  const full = requestEvents(events).filter((e) => !continuesEarlier(e.body)).map((e) => e.index);
  expect(full).toEqual([1, 2, REQUEST_CHAIN_LIMIT + 2, 2 * REQUEST_CHAIN_LIMIT + 2]);
});

test("a request the chain cannot follow is reported as damage, and the requests before it still verify", () => {
  const requests = anthropicSession(2 * REQUEST_CHAIN_LIMIT + 5, 50);
  const damaged = (change: (requests: SessionEvent[]) => void) => {
    const { events } = write(requests, { delta: true });
    change(requestEvents(events));
    return events;
  };
  const list = (request: SessionEvent) => (request.body as any).messages;
  const cases: [string, (requests: SessionEvent[]) => void, RegExp][] = [
    ["a missing request", (r) => { list(r[9]!).$prev = 400; }, /continues request 400, which is not an earlier request/],
    ["a later request", (r) => { list(r[9]!).$prev = 10; }, /not an earlier request/],
    ["a request not before it", (r) => { r[8]!.seq = 100_000; }, /which is missing from the record before it/],
    ["too much kept", (r) => { list(r[9]!).keep = 10_000; }, /fewer messages than a later request keeps/],
    ["an unknown form", (r) => { list(r[9]!).extra = true; }, /in a form this version cannot read/],
    ["a request stored raw", (r) => { r[8]!.encoding = "raw"; }, /which is not stored as references/],
    // Request 52 starts a chain over (request 2 started the one before); as a continuation the chain runs past the limit.
    ["a chain over the limit", (r) => { r[REQUEST_CHAIN_LIMIT + 1]!.body = { ...(r[REQUEST_CHAIN_LIMIT + 1]!.body as object), messages: { $prev: REQUEST_CHAIN_LIMIT + 1, keep: 1, add: [] } }; }, /chain of 51 requests, more than the 50/],
  ];
  for (const [what, change, reason] of cases) {
    const events = damaged(change);
    const target = what === "a chain over the limit" ? REQUEST_CHAIN_LIMIT + 2 : 10;
    const rebuilt = rebuildRequest(events, target);
    expect(rebuilt.ok, what).toBe(false);
    expect(!rebuilt.ok && rebuilt.reason, what).toMatch(reason);
    const rebuilder = new RequestRebuilder();
    for (const event of events) {
      if (event.type === "request" && event.index === target) {
        expect(rebuilder.rebuild(event), what).toBeUndefined();
        break;
      }
      rebuilder.add(event);
    }
    expect(rebuildRequest(events, 5).ok, what).toBe(true);
  }
});

test("reading a record to continue keeps the bodies the newest request's chain needs", () => {
  const box = sandbox();
  try {
    const requests = anthropicSession(REQUEST_CHAIN_LIMIT + 7, 50);
    const file = join(box.work, "delta.jsonl");
    writeFileSync(file, write(requests, { delta: true }).text);
    const events = readContinuationRecord(file, () => {});
    // Requests before the newest full list are let go; the newest one rebuilds.
    expect(requestEvents(events)[REQUEST_CHAIN_LIMIT - 1]!.body).toBeUndefined();
    const last = rebuildRequest(events, requests.length);
    expect(last.ok && decode(last.bytes)).toBe(decode(requests.at(-1)!.bytes));
  } finally {
    box.cleanup();
  }
});

test("a real session writes continuations by default: the rebuild check passes, `qm request` verifies it, and damage fails loudly", async () => {
  const fake: FakeProvider = startFakeProvider();
  const box = sandbox();
  try {
    const turns = ["first question", "second question", "third question", "fourth question"];
    await box.run(["login", "anthropic"], KEY + "\n");
    fake.script(...turns.map((_, i) => ({ chunks: [`Reply ${i + 1}.`] })));
    // No setting and no QM_RECORD_DELTA: the default (on from 0.5.15).
    const env = { QM_ANTHROPIC_BASE_URL: fake.url };
    expect((await box.run(RUN, turns.join("\n") + "\n", env)).code).toBe(0);
    const file = box.recordFiles()[0]!;
    const session = basename(file, ".jsonl");
    const requests = requestEvents(readEvents(file));
    const continuing = requests.filter((e) => continuesEarlier(e.body));
    expect(continuing.length).toBeGreaterThan(0);
    // The harness's rebuild check (run at cleanup too) accepts it.
    checkRecords([file]);
    for (const [i, received] of fake.requests.entries()) {
      const result = await box.run(["request", session, String(i + 1)]);
      expect(result.code).toBe(0);
      expect(result.stdout).toBe(decode(received.bytes));
      expect(result.stderr).toContain("Verified");
    }

    // The first continuation names a request that is not before it.
    const target = Number(continuing[0]!.index);
    const lines = readFileSync(file, "utf8").split("\n");
    const at = lines.findIndex((line) => line.includes('"type":"request"') && JSON.parse(line).index === target);
    const event = JSON.parse(lines[at]!);
    event.body.messages.$prev = 99;
    lines[at] = JSON.stringify(event);
    writeFileSync(file, lines.join("\n"));
    box.skipRebuildCheck("the record is damaged on purpose");
    expect(() => checkRecords([file])).toThrow(new RegExp(`request ${target}: .*continues request 99`));
    const broken = await box.run(["request", session, String(target)]);
    expect(broken.code).not.toBe(0);
    expect(broken.stdout).toBe("");
    expect(broken.stderr).toContain("VERIFICATION FAILED");
    expect((await box.run(["request", session, "1"])).stderr).toContain("Verified");
  } finally {
    await fake.stop();
    box.cleanup();
  }
});

test("a session with record.requestDeltas false writes every list whole, as before continuations existed", async () => {
  const fake: FakeProvider = startFakeProvider();
  const box = sandbox();
  try {
    await box.run(["login", "anthropic"], KEY + "\n");
    writeFileSync(join(box.home, "config.json"), JSON.stringify({ record: { requestDeltas: false } }));
    fake.script({ chunks: ["Reply 1."] }, { chunks: ["Reply 2."] }, { chunks: ["Reply 3."] });
    expect((await box.run(RUN, "one\ntwo\nthree\n", { QM_ANTHROPIC_BASE_URL: fake.url })).code).toBe(0);
    const file = box.recordFiles()[0]!;
    const requests = requestEvents(readEvents(file));
    expect(requests.length).toBe(3);
    expect(requests.some((e) => continuesEarlier(e.body))).toBe(false);
    expect(readFileSync(file, "utf8")).not.toContain('"$prev"');
    checkRecords([file]);
  } finally {
    await fake.stop();
    box.cleanup();
  }
});

test("a long session's record is a fraction of its size with continuations", () => {
  // 300 tool calls of about 1.5 KB each: a long working session.
  const requests = anthropicSession(300, 1500);
  const off = write(requests).text.length;
  const on = write(requests, { delta: true }).text.length;
  console.log(`record of 300 requests: ${(off / 1e6).toFixed(2)} MB written in full, ${(on / 1e6).toFixed(2)} MB with continuations (${((on / off) * 100).toFixed(0)}%)`);
  expect(on).toBeLessThan(off / 2);
});
