/**
 * Opt-in fallbacks (milestone twelve, ticket 02; ADR-0026), in-process over the fake provider: a rate limit
 * (429) or an overload (529) that outlasts the gateway's retries sends the turn on to the fallback the settings
 * list, recorded as `model_changed { reason: { kind: "fallback", from, to, error } }` before the next request,
 * and the turn completes. Nothing else falls back: no fallback listed, another error, a kind the rule leaves
 * out, or a provider that is not logged in each end the turn in its error as before. Every record rebuilds.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliText } from "../src/cli-output.ts";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { exchange } from "../src/exchange.ts";
import { noExtensions } from "../src/extensions.ts";
import { connect } from "../src/gateway.ts";
import type { FallbackRule } from "../src/model-roles.ts";
import { modelInEffect } from "../src/model-switch.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { newSessionId, readEvents } from "../src/record.ts";
import { limitKind } from "../src/retry.ts";
import { Session } from "../src/runner.ts";
import { loadSettings } from "../src/settings.ts";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

const ENV = ["QM_HOME", "QM_AGENTS_HOME", "QM_ANTHROPIC_BASE_URL", "QM_MAX_RETRIES", "QM_RETRY_BASE_MS"] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));
let fake: FakeProvider;
let root: string;
let work: string;
const sessionsDir = () => join(root, "home", "sessions");
const recordFiles = () => (existsSync(sessionsDir()) ? readdirSync(sessionsDir()).filter((f) => f.endsWith(".jsonl")).map((f) => join(sessionsDir(), f)) : []);

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-fallback-"));
  work = join(root, "work");
  mkdirSync(join(work, ".quartermaster"), { recursive: true });
  process.env.QM_HOME = join(root, "home");
  process.env.QM_AGENTS_HOME = join(root, "agents");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  // One retry, at once: the gateway's retries run before any fallback is taken.
  process.env.QM_MAX_RETRIES = "1";
  process.env.QM_RETRY_BASE_MS = "0";
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  try {
    // Every record passes the hash check and the rebuild check (ADR-0013), across the switch.
    checkRecords(recordFiles());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const SONNET = '"model":"claude-sonnet-4-5"';
const HAIKU = '"model":"claude-haiku-4-5"';
const rateLimited = () => failure({ status: 429, errorType: "rate_limit_error", errorMessage: "Number of requests has exceeded your rate limit", match: SONNET });

async function session(models: { roles?: Record<string, string>; fallbacks?: FallbackRule[] }, role?: string, allowedModels?: string[]) {
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ models, ...(allowedModels ? { workers: { allowedModels } } : {}) }));
  const events: RunnerEvent[] = [];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    settings: loadSettings(work),
    onEvent: (event) => events.push(event),
    readAnswer: async () => "y",
    extensions: noExtensions(newSessionId()),
    ...(role ? { role } : {}),
  });
  return { s, events, record: () => readEvents(s.record.path) };
}

test("typed limits: 429 and rate-limit errors are rate limits, 529 and overloaded server errors overloads, nothing else", () => {
  const of = (status: number | null, errorType: string | null = null, message = "") => limitKind({ status, errorType, errorCode: null, message });
  expect(of(429)).toBe("rate_limit");
  expect(of(400, "rate_limit_error")).toBe("rate_limit");
  expect(of(529, "overloaded_error")).toBe("overloaded");
  expect(of(503, null, "The model is overloaded")).toBe("overloaded");
  expect(of(500, "api_error", "internal")).toBeUndefined();
  expect(of(400, "invalid_request_error", "overloaded words in a bad request")).toBeUndefined();
  expect(of(null, null, "ECONNRESET")).toBeUndefined();
});

test("a 429 that outlasts the retries goes on to the listed fallback, recorded with why, and the turn completes", async () => {
  fake.script(rateLimited(), rateLimited(), { chunks: ["Haiku here."], match: HAIKU });
  const { s, events, record } = await session({ fallbacks: [{ from: "anthropic/claude-sonnet-4-5", to: "anthropic/claude-haiku-4-5" }] });
  expect(await s.turn("hello")).toBe(true);
  s.end("user_exit");

  // Sent: the request, its one retry, then the fallback's.
  expect(fake.requests.map((r) => r.json.model)).toEqual(["claude-sonnet-4-5", "claude-sonnet-4-5", "claude-haiku-4-5"]);
  const events_ = record();
  const change = events_.find((e) => e.type === "model_changed")!;
  expect(change).toMatchObject({
    provider: "anthropic",
    model: "claude-haiku-4-5",
    reason: {
      kind: "fallback",
      from: "anthropic/claude-sonnet-4-5",
      to: "anthropic/claude-haiku-4-5",
      error: { kind: "rate_limit", status: 429, message: "Number of requests has exceeded your rate limit" },
    },
  });
  // After the final failure, before the request it applies to.
  const failed = events_.filter((e) => e.type === "request_failed");
  expect(failed).toHaveLength(2);
  expect(change.seq).toBeGreaterThan(failed.at(-1)!.seq);
  const haikuRequest = events_.find((e) => e.type === "request" && String(e.body ?? "").includes(HAIKU)) ?? events_.filter((e) => e.type === "request").at(-1)!;
  expect(change.seq).toBeLessThan(haikuRequest.seq);
  expect(checkRecord(events_)).toEqual([]);

  // A quiet line, in the exchange and on the command line; no failure line, and the turn ended well.
  const line = exchange(events_).find((item) => item.kind === "model_changed") as { text: string; reason?: { kind: string } };
  expect(line.text).toMatch(/^Switched to claude-haiku-4-5 \(Anthropic\).* after a rate limit on anthropic\/claude-sonnet-4-5$/);
  expect(line.reason?.kind).toBe("fallback");
  const told = events.find((e) => e.type === "model_changed")!;
  expect(cliText(told).err).toContain("after a rate limit on anthropic/claude-sonnet-4-5.");
  expect(events.some((e) => e.type === "failure")).toBe(false);
  expect(events.find((e) => e.type === "turn_ended")).toMatchObject({ ok: true });
  // The session stays on the fallback; the turn's usage is the fallback's.
  expect(modelInEffect(events_)).toMatchObject({ model: "claude-haiku-4-5" });
  const usage = events_.filter((e) => e.type === "turn_usage");
  expect(usage.map((u) => [u.model, u.requests])).toEqual([["claude-haiku-4-5", 1]]);
});

test("no fallback listed: the 429 ends the turn in its error, as before", async () => {
  fake.script(rateLimited(), rateLimited());
  const { s, events, record } = await session({ fallbacks: [{ from: "anthropic/claude-opus-4-7", to: "anthropic/claude-haiku-4-5" }] });
  expect(await s.turn("hello")).toBe(false);
  s.end("user_exit");
  expect(fake.requests).toHaveLength(2);
  expect(record().some((e) => e.type === "model_changed")).toBe(false);
  const failed = events.find((e) => e.type === "failure") as { text: string };
  expect(failed.text).toContain("This is a rate limit, and it gave up after 2 attempts.");
  expect(failed.text).not.toContain("fallback");
});

test("an error that is not a rate limit or overload never falls back, nor does a kind the rule leaves out", async () => {
  fake.script(failure({ status: 500, errorType: "api_error", errorMessage: "internal", match: SONNET }), failure({ status: 500, errorType: "api_error", errorMessage: "internal", match: SONNET }));
  const first = await session({ fallbacks: [{ from: "anthropic/claude-sonnet-4-5", to: "anthropic/claude-haiku-4-5" }] });
  expect(await first.s.turn("hello")).toBe(false);
  first.s.end("user_exit");

  fake.script(
    failure({ status: 529, errorType: "overloaded_error", errorMessage: "Overloaded", match: SONNET }),
    failure({ status: 529, errorType: "overloaded_error", errorMessage: "Overloaded", match: SONNET }),
  );
  const second = await session({ fallbacks: [{ from: "anthropic/claude-sonnet-4-5", to: "anthropic/claude-haiku-4-5", on: ["rate_limit"] }] });
  expect(await second.s.turn("hello")).toBe(false);
  second.s.end("user_exit");
  expect(fake.requests.every((r) => r.json.model === "claude-sonnet-4-5")).toBe(true);
  expect([...first.record(), ...second.record()].some((e) => e.type === "model_changed")).toBe(false);
  expect((second.events.find((e) => e.type === "failure") as { text: string }).text).toContain("the provider being overloaded");
});

test("a fallback never goes to a provider that is not logged in; the next listed one is taken instead", async () => {
  fake.script(rateLimited(), rateLimited(), { chunks: ["Haiku here."], match: HAIKU });
  const { s, events, record } = await session({
    fallbacks: [
      { from: "anthropic/claude-sonnet-4-5", to: "copilot/gpt-4.1" },
      { from: "anthropic/claude-sonnet-4-5", to: "anthropic/claude-haiku-4-5" },
    ],
  });
  expect(await s.turn("hello")).toBe(true);
  s.end("user_exit");
  expect(record().filter((e) => e.type === "model_changed").map((e) => (e.reason as { to: string }).to)).toEqual(["anthropic/claude-haiku-4-5"]);
  expect(events.some((e) => e.type === "failure")).toBe(false);

  // With only the copilot one listed, the turn fails as before and says why the fallback was not taken.
  fake.script(rateLimited(), rateLimited());
  const other = await session({ fallbacks: [{ from: "anthropic/claude-sonnet-4-5", to: "copilot/gpt-4.1" }] });
  expect(await other.s.turn("hello")).toBe(false);
  other.s.end("user_exit");
  expect(other.record().some((e) => e.type === "model_changed")).toBe(false);
  expect((other.events.find((e) => e.type === "failure") as { text: string }).text).toContain("The fallback copilot/gpt-4.1 was not used: copilot is not logged in.");
});

test("mid-turn, after a tool call: the fallback answers the rest, by role, and each part of the turn keeps its own model's usage", async () => {
  await Bun.write(join(work, "notes.txt"), "hi\n");
  fake.script(
    { chunks: ["Reading."], toolUse: { id: "toolu_1", name: "read", input: { path: "notes.txt" } }, usage: { input: 100, output: 10 }, match: SONNET },
    rateLimited(),
    rateLimited(),
    // A chain: the fallback is rate limited too, and goes on to the next for the role; never back to sonnet.
    failure({ status: 429, errorType: "rate_limit_error", errorMessage: "limit", match: HAIKU }),
    failure({ status: 429, errorType: "rate_limit_error", errorMessage: "limit", match: HAIKU }),
    { chunks: ["It says hi."], usage: { input: 120, output: 5 }, match: '"model":"claude-opus-4-7"' },
  );
  const { s, events, record } = await session(
    {
      roles: { implement: "anthropic/claude-sonnet-4-5" },
      fallbacks: [
        { from: "implement", to: "anthropic/claude-haiku-4-5" },
        { from: "anthropic/claude-haiku-4-5", to: "anthropic/claude-opus-4-7" },
        { from: "anthropic/claude-opus-4-7", to: "anthropic/claude-sonnet-4-5" },
      ],
    },
    "implement",
  );
  expect(await s.turn("read the notes")).toBe(true);
  s.end("user_exit");

  expect(fake.requests.map((r) => r.json.model)).toEqual([
    "claude-sonnet-4-5",
    "claude-sonnet-4-5",
    "claude-sonnet-4-5",
    "claude-haiku-4-5",
    "claude-haiku-4-5",
    "claude-opus-4-7",
  ]);
  // The fallback's request carries the tool call and its result, and no failed reply.
  const last = fake.requests.at(-1)!.json.messages.map((m: any) => m.role);
  expect(last).toEqual(["user", "assistant", "user"]);
  const events_ = record();
  expect(events_[0]).toMatchObject({ type: "session_start", role: "implement" });
  expect(events_.filter((e) => e.type === "model_changed").map((e) => e.reason)).toEqual([
    expect.objectContaining({ kind: "fallback", from: "anthropic/claude-sonnet-4-5", to: "anthropic/claude-haiku-4-5", role: "implement" }),
    expect.objectContaining({ kind: "fallback", from: "anthropic/claude-haiku-4-5", to: "anthropic/claude-opus-4-7", role: "implement" }),
  ]);
  expect(modelInEffect(events_)).toMatchObject({ model: "claude-opus-4-7", role: "implement" });
  // The part sonnet answered is its own usage, at its prices; the rest is opus's.
  expect(events_.filter((e) => e.type === "turn_usage").map((u) => [u.model, u.requests])).toEqual([
    ["claude-sonnet-4-5", 1],
    ["claude-opus-4-7", 1],
  ]);
  expect(checkRecord(events_)).toEqual([]);
  expect(events.find((e) => e.type === "turn_ended")).toMatchObject({ ok: true });
});

for (const deniedBy of ["workers.allowedModels", "agents.providers", undefined]) {
  test(`worker fallback: ${deniedBy ? `blocked by ${deniedBy}` : "permitted"}`, async () => {
    const allowed = !deniedBy;
    const from = "anthropic/claude-sonnet-4-5";
    const to = deniedBy === "agents.providers" ? "copilot/gpt-4.1" : "anthropic/claude-haiku-4-5";
    const match = "You are a worker. Another session, the chief";
    const limit = () => ({...rateLimited(), match});
    fake.script(
      {chunks: [], toolUse: {id: "job", name: "delegate", input: {jobs: [{brief: "Count lines.", access: "read"}]}}},
      limit(), limit(), {chunks: ["Counted."], match: HAIKU}, {chunks: ["Chief done."]},
    );
    const {s} = await session({fallbacks: [{from, to}]}, undefined, deniedBy === "workers.allowedModels" ? [from] : [from, to]);
    await s.turn("delegate");
    s.end("user_exit");
    const requests = fake.requests.filter(r => JSON.stringify(r.json.messages).includes(match));
    expect(requests.map(r => r.json.model)).toEqual(["claude-sonnet-4-5", "claude-sonnet-4-5", ...(allowed ? ["claude-haiku-4-5"] : [])]);
    const worker = recordFiles().map(readEvents).find(record => record.some(e => e.type === "started_from" && e.kind === "brief"))!;
    expect(worker.filter(e => e.type === "model_changed")).toHaveLength(allowed ? 1 : 0);
    if (deniedBy) expect(JSON.stringify(worker.find(e => e.type === "worker_report"))).toContain(deniedBy);
  });
}
