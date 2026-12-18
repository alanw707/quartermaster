import { historyRead } from "../src/serve/history.ts";
import { recordRevision } from "../src/sessions.ts";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The Inspector through `qm serve`: a session's requests, one request split
 * into its parts with an Estimated Split of its tokens, and its raw bytes,
 * on records made by real `qm run` sessions against the fake providers.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

async function session(args: string[], input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(args, input, env);
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

const readNotes = { toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } } };

test("a dropped response stream counts as one failure in both the Inspector and output profile", async () => {
  fake.script({ chunks: ["Half a "], dropMidStream: true }, { chunks: ["Whole."] });
  const id = await session(SONNET, "first\nsecond\n");
  core = await serve(box);
  const url = `/api/sessions/${id}`;
  const { requests } = await core.json(url + "/requests");
  expect(requests.map((request: { failed: boolean }) => request.failed)).toEqual([true, false]);
  const profile = await core.json(url + "/output-profile");
  expect(profile).toMatchObject({ failedRequests: 1, retries: 0, tokenRenewals: 0 });
  expect(JSON.stringify(profile)).not.toContain("Half a ");
});

test("a session's requests are listed with number, turn, byte length, whether each failed or was a retry, its reported tokens and what its reply did", async () => {
  fake.script(
    { chunks: ["Reading."], ...readNotes, usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1100, output: 10 } },
    failure({ status: 529, errorType: "overloaded_error", errorMessage: "Overloaded", retryAfter: "0" }),
    { chunks: ["Second."], usage: { input: 1200, output: 10 } },
  );
  const id = await session(SONNET, "read the notes\nagain\n");

  core = await serve(box);
  const body = await core.json(`/api/sessions/${id}/requests`);
  await core.json("/api/sessions");
  expect(await core.json(`/api/sessions/${id}/requests`)).toEqual(body);

  const sent = fake.requests.map((r) => r.bytes.length);
  expect(body.requests.map(({ index, turn, byteLength, failed, retry }: any) => ({ index, turn, byteLength, failed, retry }))).toEqual([
    { index: 1, turn: 1, byteLength: sent[0], failed: false, retry: false },
    { index: 2, turn: 1, byteLength: sent[1], failed: false, retry: false },
    { index: 3, turn: 2, byteLength: sent[2], failed: true, retry: false },
    { index: 4, turn: 2, byteLength: sent[3], failed: false, retry: true },
  ]);
  // The tokens each response reported, and what the reply did: the tools it called, or why it stopped.
  expect(body.requests[0]).toMatchObject({ tokens: { sent: 1000, cached: 0, written: 0, output: 20 }, stop: "toolUse", calls: [{ name: "read", arguments: { path: "notes.txt" } }], cacheMiss: false });
  expect(body.requests[1]).toMatchObject({ tokens: { sent: 1100, cached: 0, written: 0, output: 10 }, stop: "stop", calls: [] });
  expect(body.requests[2].tokens).toBeNull();
  expect(body.requests[3]).toMatchObject({ tokens: { sent: 1200, output: 10 } });
  expect(typeof body.requests[0].ms).toBe("number");
  // Each turn headed by the message that started it, and the limit the context is measured against.
  expect(body.turns).toEqual([
    { turn: 1, message: "read the notes" },
    { turn: 2, message: "again" },
  ]);
  expect(body.limit).toEqual({ tokens: 200_000, source: "price_table" });
}, 30_000);

test("a request that read less from cache than the answered one before it is marked a cache miss", async () => {
  fake.script(
    { chunks: ["Reading."], ...readNotes, usage: { input: 100, output: 20, cacheRead: 900, cacheWrite: 50 } },
    { chunks: ["Read it."], usage: { input: 1100, output: 10, cacheRead: 0 } },
  );
  const id = await session(SONNET, "read the notes\n");

  core = await serve(box);
  const body = await core.json(`/api/sessions/${id}/requests`);
  expect(body.requests.map((r: any) => r.cacheMiss)).toEqual([false, true]);
  expect(body.requests[0].tokens).toEqual({ sent: 1050, input: 100, cached: 900, written: 50, output: 20, cacheReported: true });
}, 30_000);

test("a request is split into its parts, each with its category and marked new, changed or same against the request before", async () => {
  fake.script(
    { chunks: ["Reading."], ...readNotes, usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1100, output: 10 } },
  );
  const id = await session(SONNET, "read the notes\n");

  core = await serve(box);
  const first = await core.json(`/api/sessions/${id}/requests/1`);
  const second = await core.json(`/api/sessions/${id}/requests/2`);

  const overview = await core.json(`/api/sessions/${id}/requests/2/overview`);
  for (const part of overview.parts) {
    expect(part).not.toHaveProperty("text");
    expect(part).not.toHaveProperty("typed");
    for (const section of part.breakdown ?? []) expect(section).not.toHaveProperty("text");
  }
  for (const i of [2, 4]) {
    const part = await core.json(`/api/sessions/${id}/requests/2/parts/${i}`);
    expect(part.text).toEqual(second.parts[i].text);
    expect(part.typed).toEqual(second.parts[i].typed);
    expect(part.hash).toEqual(overview.parts[i].hash);
  }
  expect(first).toMatchObject({ index: 1, turn: 1, verified: true, wire: "anthropic-messages" });
  expect(first.parts.map((p: any) => [p.category, p.change])).toEqual([
    ["system_prompt", "new"],
    ["tool_definitions", "new"],
    ["user_message", "new"],
  ]);
  // The cache marker moved off the user message; the message itself is the same.
  expect(second.parts.map((p: any) => [p.category, p.change])).toEqual([
    ["system_prompt", "same"],
    ["tool_definitions", "same"],
    ["user_message", "same"],
    ["model_reply", "new"],
    ["tool_result", "new"],
  ]);
  const [system, tools, user, reply, result] = second.parts;
  expect(system.text).toContain("You are a pragmatic, senior software engineer");
  expect(tools.text).toContain('"name": "read"');
  expect(user.text).toBe("read the notes");
  expect(reply.text).toContain("Reading.");
  expect(result.text).toContain("second line");
  expect(user.characters).toBe(first.parts[2].characters);
  expect(user.hash).toBe(first.parts[2].hash);
  for (const part of second.parts) {
    expect(part.characters).toBeGreaterThan(0);
    expect(part.hash).toMatch(/^sha256:/);
  }
}, 30_000);

test("the estimated split shares the reported input total out over the parts by characters, and the response's usage is shown", async () => {
  fake.script(
    { chunks: ["Reading."], ...readNotes, usage: { input: 1000, output: 20, cacheRead: 3000, cacheWrite: 400 } },
    { chunks: ["Read it."], usage: null },
  );
  const id = await session(SONNET, "read the notes\n");

  core = await serve(box);
  const reported = await core.json(`/api/sessions/${id}/requests/1`);

  expect(reported.response).toMatchObject({ tokens: { input: 1000, output: 20, cacheRead: 3000, cacheWrite: 400 }, stopReason: "toolUse" });
  expect(reported.split).toMatchObject({ estimated: true, basis: "reported", total: 4400 });
  expect(reported.split.label).toContain("estimated");
  const tokens = reported.parts.map((p: any) => p.estimatedTokens);
  expect(tokens.reduce((a: number, b: number) => a + b, 0)).toBe(4400);
  const characters = reported.parts.reduce((sum: number, p: any) => sum + p.characters, 0);
  for (const part of reported.parts) expect(Math.abs(part.estimatedTokens - (4400 * part.characters) / characters)).toBeLessThan(1);

  // No usage on the second response: the local count (a token per four characters) is used, and says so.
  const local = await core.json(`/api/sessions/${id}/requests/2`);
  expect(local.response.tokens).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  expect(local.split).toMatchObject({ estimated: true, basis: "counted_locally" });
  expect(local.split.label).toContain("counted locally");
  for (const part of local.parts) expect(part.estimatedTokens).toBe(Math.ceil(part.characters / 4));
  expect(local.split.total).toBe(local.parts.reduce((sum: number, p: any) => sum + p.estimatedTokens, 0));
}, 30_000);

test("the cached prefix ends at the last leading part that fits in the cached-read tokens, and a shorter prefix than the request before's is flagged", async () => {
  fake.script(
    { chunks: ["One."], usage: { input: 100, output: 5, cacheWrite: 4000 } },
    { chunks: ["Two."], usage: { input: 10, output: 5, cacheRead: 4100 } },
    { chunks: ["Three."], usage: { input: 4200, output: 5, cacheRead: 0 } },
  );
  const id = await session(SONNET, "alpha\nbeta\ngamma\n");

  core = await serve(box);
  const [first, second, third] = await Promise.all([1, 2, 3].map((n) => core!.json(`/api/sessions/${id}/requests/${n}`)));

  // Nothing read from cache: no prefix, and nothing before it to compare with.
  expect(first.cache).toMatchObject({ reported: true, cachedReadTokens: 0, parts: 0, shorterThanBefore: false });
  expect(first.parts.every((p: any) => !p.cached)).toBe(true);

  // 4,100 of 4,110 tokens from cache: every part but the newest user message.
  expect(second.cache).toMatchObject({ reported: true, cachedReadTokens: 4100, parts: second.parts.length - 1, shorterThanBefore: false });
  expect(second.parts.map((p: any) => p.cached)).toEqual([...second.parts.slice(1).map(() => true), false]);
  const covered = second.parts.slice(0, -1).reduce((sum: number, p: any) => sum + p.estimatedTokens, 0);
  expect(covered).toBeLessThanOrEqual(4100);
  expect(covered + second.parts.at(-1).estimatedTokens).toBeGreaterThan(4100);

  // The next request read nothing from cache: the prefix broke.
  expect(third.cache).toMatchObject({ reported: true, cachedReadTokens: 0, parts: 0, shorterThanBefore: true, cachedReadTokensBefore: 4100 });
  // Why: the third request repeats all of the second, so the provider no longer held the cache.
  expect(third.cache.cause).toMatchObject({ against: 2, what: "nothing" });
  expect(third.cache.cause.text).toContain("Nothing in the prefix changed against request 2. The provider may have expired or evicted the cache, or the prefix may be too short to cache.");
  expect(third.cache.cause.idleMs).toBeGreaterThanOrEqual(0);
  // A request whose cache held has no cause to name.
  expect(second.cache.cause).toBeUndefined();
}, 30_000);

test("when the cached-read tokens end inside a part, that part is marked partly cached with its estimated cached tokens", async () => {
  // As in the real Copilot run: a long user message the provider cached most of, its cache ending partway through it.
  const long = "the long message ".repeat(6000).trim();
  fake.script(
    { chunks: ["One."], usage: { input: 100, output: 5, cacheWrite: 9900 } },
    { chunks: ["Two."], usage: { input: 5000, output: 5, cacheRead: 5000 } },
  );
  const id = await session(SONNET, `${long}\nbeta\n`);

  core = await serve(box);
  const second = await core.json(`/api/sessions/${id}/requests/2`);

  const [system, tools, message, ...after] = second.parts;
  expect(message).toMatchObject({ category: "user_message", cached: false, partlyCached: true });
  // The two whole parts before it are cached; the rest of the 5,000 cached tokens fall in the message.
  expect(system).toMatchObject({ cached: true, partlyCached: false, cachedTokens: system.estimatedTokens });
  expect(tools).toMatchObject({ cached: true, partlyCached: false, cachedTokens: tools.estimatedTokens });
  expect(message.cachedTokens).toBe(5000 - system.estimatedTokens - tools.estimatedTokens);
  expect(message.cachedTokens).toBeGreaterThan(0);
  expect(message.cachedTokens).toBeLessThan(message.estimatedTokens);
  expect(after.length).toBeGreaterThan(0);
  for (const part of after) expect(part).toMatchObject({ cached: false, partlyCached: false, cachedTokens: 0 });
  expect(second.cache).toMatchObject({ reported: true, cachedReadTokens: 5000, parts: 2, endsAfter: 1, endsInside: { position: 2, cachedTokens: message.cachedTokens } });
}, 30_000);

test("a request that read as many cached tokens as the request before is not flagged, however the two estimated splits fall", async () => {
  fake.script(
    { chunks: ["One."], usage: { input: 100, output: 5, cacheWrite: 4000 } },
    { chunks: ["Two."], usage: { input: 10, output: 5, cacheRead: 4100 } },
    // More cached tokens than before, but a far larger reported total: the split gives every part
    // several times the tokens it had, so fewer leading parts fit in the cached tokens.
    { chunks: ["Three."], usage: { input: 20000, output: 5, cacheRead: 4105 } },
  );
  const id = await session(SONNET, "alpha\nbeta\ngamma\n");

  core = await serve(box);
  const [second, third] = await Promise.all([2, 3].map((n) => core!.json(`/api/sessions/${id}/requests/${n}`)));

  expect(third.cache.parts).toBeLessThan(second.cache.parts);
  expect(third.cache).toMatchObject({ reported: true, cachedReadTokens: 4105, shorterThanBefore: false, cachedReadTokensBefore: 4100 });
}, 30_000);

test("a request's raw bytes are the bytes sent, verified against their hash, with the statement qm request prints", async () => {
  fake.script({ chunks: ["Reading."], ...readNotes, usage: { input: 1000, output: 20 } }, { chunks: ["Read it."], usage: { input: 1100, output: 10 } });
  const id = await session(SONNET, "read the notes\n");
  const printed = await box.run(["request", id, "2"]);

  core = await serve(box);
  const response = await core.api(`/api/sessions/${id}/requests/2/raw`);

  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  expect(Buffer.from(bytes).equals(Buffer.from(fake.requests[1]!.bytes))).toBe(true);
  const statement = response.headers.get("x-qm-verification");
  // Beside it, the rebuild check's statement (ADR-0013): the two lines `qm request` prints.
  const rebuilt = response.headers.get("x-qm-rebuild-check");
  expect(`${statement}
${rebuilt}`).toBe(printed.stderr.trim());
  expect(rebuilt).toBe("Rebuilt: each of request 2's 3 messages follows from the record's message events, one by one.");
  const inspected = await core.json(`/api/sessions/${id}/requests/2`);
  expect(inspected.verification).toBe(statement);
  expect(inspected.rebuildCheck).toEqual({ ok: true, statement: rebuilt });
}, 30_000);

test("a tampered record is refused: the inspector shows no parts and no bytes, and says why", async () => {
  fake.script({ chunks: ["Reading."], ...readNotes, usage: { input: 1000, output: 20 } }, { chunks: ["Read it."], usage: { input: 1100, output: 10 } });
  const id = await session(SONNET, "read the notes\n");
  // Change the tool result stored in the record: request 2 no longer rebuilds to the bytes sent.
  const file = `${box.home}/sessions/${id}.jsonl`;
  const text = readFileSync(file, "utf8");
  expect(text).toContain("second line");
  writeFileSync(file, text.replaceAll("second line", "forged line"));
  box.skipRebuildCheck("the record is tampered with on purpose");

  core = await serve(box);
  const inspected = await core.json(`/api/sessions/${id}/requests/2`);
  expect(inspected).toMatchObject({ index: 2, verified: false });
  expect(inspected.reason).toContain("does not match the hash");
  expect(inspected.parts).toBeUndefined();
  expect(JSON.stringify(inspected)).not.toContain("forged line");

  const raw = await core.api(`/api/sessions/${id}/requests/2/raw`);
  expect(raw.status).toBe(422);
  const body = (await raw.json()) as any;
  expect(body.error).toContain("VERIFICATION FAILED");
  expect(JSON.stringify(body)).not.toContain("forged line");

  // Request 1 never held the tool result, so it still verifies.
  expect((await core.json(`/api/sessions/${id}/requests/1`)).verified).toBe(true);
}, 30_000);

test("queued output profiles use the latest worker snapshot and preserve damaged line diagnostics", async () => {
  fake.script({ chunks: ["Hello"], usage: { input: 200, output: 14 } });
  const id = await session(SONNET, "go\n");
  const path = box.recordFiles()[0]!;
  const revision = recordRevision(path);
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  writeFileSync(path, lines.slice(0, -1).join("\n") + "\n");
  expect(await historyRead({ mode: "output-profile", path, revision })).toMatchObject({ reported: 14 });
  box.skipRebuildCheck("Deliberately invalid middle line");
  lines.splice(3, 0, "not JSON");
  writeFileSync(path, lines.join("\n") + "\n");
  core = await serve(box);
  const response = await core.api(`/api/sessions/${id}/output-profile`);
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ line: 4 });
});
