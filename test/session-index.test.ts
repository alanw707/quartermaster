import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { observeAppend, buildIndex, project, recordRevision } from "../src/session-index.ts";
import { forgetHistory, readSession, summariseFile } from "../src/sessions.ts";
import { rebuildRequest, sha256 } from "../src/requests.ts";
import { sandbox, serve, type Served } from "./harness.ts";

test("extend a verified prefix only, including multibyte offsets and rewritten or torn tails", () => {
  const box = sandbox();
  const path = join(box.work, "record.jsonl");
  const line = (type: string) => JSON.stringify({ type, time: "中文", seq: 1 }) + "\n";
  const scan = (old?: ReturnType<typeof buildIndex>["index"]) => buildIndex(path, recordRevision(path), e => e, old);
  try {
    writeFileSync(path, line("one"));
    const first = scan();
    appendFileSync(path, line("two"));
    const second = scan(first.index);
    expect(second.parsedBytes).toBe(Buffer.byteLength(line("two")));
    expect(project(path, first.index, "history", e => e)).toBeUndefined();
    expect(project(path, second.index, "history", events => events.map(e => e.type))).toEqual(["one", "two"]);
    writeFileSync(path, line("new") + line("two") + line("three"));
    const replaced = scan(second.index);
    expect(replaced.index.facts[0]?.type).toBe("new");
    expect(replaced.parsedBytes).toBe(statSync(path).size);
    appendFileSync(path, '{"type":');
    const torn = scan(replaced.index);
    expect(torn.index.strict).toBe(false);
    appendFileSync(path, '"end"}\n');
    expect(scan(torn.index).index.facts.at(-1)?.type).toBe("end");
  } finally { box.cleanup(); }
});

test("local appends read only the new bytes, external changes invalidate the witness", () => {
  const box = sandbox();
  const path = join(box.work, "live.jsonl");
  try {
    const event = JSON.stringify({ type: "request", body: "x".repeat(1024 * 1024) }) + "\n";
    writeFileSync(path, event);
    const scan = (old?: ReturnType<typeof buildIndex>["index"]) => buildIndex(path, recordRevision(path), e => e, old);
    const first = scan();
    const line = '{"type":"session_end"}\n';
    observeAppend(path, () => appendFileSync(path, line));
    const appended = scan(first.index);
    expect(appended.readBytes).toBe(Buffer.byteLength(line));
    appendFileSync(path, line);
    const outside = scan(appended.index);
    expect(outside.readBytes).toBe(statSync(path).size);
    expect(outside.parsedBytes).toBe(Buffer.byteLength(line));
  } finally { box.cleanup(); }
});

test("worker brief titles and costs agree with an unindexed record", () => {
  const box = sandbox();
  const path = join(box.work, "worker.jsonl");
  try {
    writeFileSync(path, [
      { type: "session_start", sessionId: "worker" },
      { type: "started_from", kind: "brief", chief: "chief", text: "## Brief\nInspect the history" },
      { type: "user_message", typed: "Boilerplate" },
      { type: "session_end", reason: "done" },
    ].map(row => JSON.stringify(row)).join("\n"));
    expect(summariseFile(path)).toEqual(readSession(path).summary);
    expect(summariseFile(path).title).toBe("Inspect the history");
  } finally { forgetHistory(path); box.cleanup(); }
});

test("legacy Responses inline inputs with shared tools still require exact hash verification", () => {
  const body = { instructions: "inline", input: [{ role: "user", content: "hi" }], tools: [] };
  const record = [
    { type: "block", seq: 0, time: "", id: "tools", value: [] },
    { type: "request", seq: 1, time: "", index: 1, hash: sha256(JSON.stringify(body)), encoding: "refs", body: { ...body, tools: { $block: "tools" } } },
  ];
  expect(rebuildRequest(record, 1).ok).toBe(true);
  body.input[0]!.content = "tampered";
  expect(rebuildRequest(record, 1).ok).toBe(false);
});

// CI runs the same 1,000-request shape at a smaller size. Run with
// QM_INDEX_STRESS=1 for a gigabyte of request captures on a local disk.
const stress = process.env.QM_INDEX_STRESS === "1";
test("1,000 requests survive restart, lazy inspection, cache damage, and an append", async () => {
  const box = sandbox();
  box.skipRebuildCheck("Synthetic records. Hash verification is checked through the API.");
  const id = "20261213-000000-abc123";
  const dir = join(box.home, "sessions");
  const path = join(dir, id + ".jsonl");
  const base = "/api/sessions/" + id;
  let core: Served | undefined;
  try {
    mkdirSync(dir, { recursive: true });
    const time = "2026-12-13T00:00:00Z";
    writeFileSync(path, JSON.stringify({ type: "session_start", time, seq: 0, sessionId: id }) + "\n");
    const body = JSON.stringify({ model: "test", messages: [{ role: "user", content: "private-marker" + "x".repeat(stress ? 1024 * 1024 : 2048) }] });
    const hash = sha256(body);
    const append = (index: number) => appendFileSync(path, JSON.stringify({
      type: "request", seq: index, index, time, encoding: "raw", body, hash, byteLength: Buffer.byteLength(body),
    }) + "\n");
    for (let i = 1; i <= 1000; i++) append(i);
    core = await serve(box);
    const start = performance.now();
    await core.json("/api/sessions");
    const initial = performance.now() - start;
    const cache = join(box.home, "cache", "history-v3");
    const file = join(cache, readdirSync(cache).find(n => n.endsWith(".json"))!);
    expect(statSync(file).size).toBeLessThan(512 * 1024);
    expect(readFileSync(file, "utf8")).not.toContain("private-marker");
    await core.stop();
    core = await serve(box);
    const now = performance.now();
    await core.json("/api/sessions");
    const restart = performance.now() - now;
    const open = performance.now();
    expect((await core.json(base + "/requests")).requests).toHaveLength(1000);
    const list = performance.now() - open;
    const inspect = performance.now();
    expect((await core.json(base + "/requests/1000")).verified).toBe(true);
    const detail = performance.now() - inspect;
    expect(await (await core.api(base + "/requests/1/raw")).text()).toBe(body);
    if (stress) {
      console.log({ bytes: statSync(path).size, initial, restart, list, detail });
      expect(restart).toBeLessThan(500);
      expect(list + detail).toBeLessThan(2000);
    }
    await core.stop();
    writeFileSync(file, "damaged cache");
    core = await serve(box);
    await core.json("/api/sessions");
    expect((await core.json(base + "/requests")).requests).toHaveLength(1000);
    append(1001);
    expect((await core.json(base + "/requests")).requests).toHaveLength(1001);
    writeFileSync(path, "invalid\n{}\n");
    expect((await core.api(base + "/requests")).status).toBe(422);
  } finally {
    try { await core?.stop(); } finally { box.cleanup(); }
  }
}, stress ? 180000 : 30000);
