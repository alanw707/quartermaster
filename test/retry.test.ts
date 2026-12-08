import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let fake: FakeProvider;
let box: Sandbox;
let env: Record<string, string>;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  // Waits are cut short so the suite stays fast; the record still shows what was asked for.
  env = { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "1", QM_RETRY_MAX_WAIT_MS: "20" };
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  await fake.stop();
  box.cleanup();
});

const sha256 = (bytes: Uint8Array | string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const events = (type: string) => box.records()[0]!.filter((e) => e.type === type) as any[];
const sessionId = () => basename(box.recordFiles()[0]!, ".jsonl");

/** Every request of the session reprints, verified, as the bytes the fake received. */
async function expectAllVerified(sent: Uint8Array[]) {
  expect(events("request")).toHaveLength(sent.length);
  for (const [i, bytes] of sent.entries()) {
    const result = await box.run(["request", sessionId(), String(i + 1)]);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("Verified");
    expect(sha256(result.stdout)).toBe(sha256(bytes));
  }
}

test("a rate limit and a server error are retried, announced, recorded, and the reply arrives", async () => {
  fake.script(
    failure({ status: 429, errorType: "rate_limit_error", errorMessage: "Number of requests has exceeded your rate limit", retryAfter: "7" }),
    failure({ status: 529, errorType: "overloaded_error", errorMessage: "Overloaded" }),
    { chunks: ["Got ", "there."] },
  );

  const result = await box.run(RUN, "hello\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Got there.");
  expect(fake.requests).toHaveLength(3);
  expect(result.stderr).toContain("request 1 failed: 429 rate_limit_error: Number of requests has exceeded your rate limit");
  expect(result.stderr).toContain("retry 1 of 3");
  expect(result.stderr).toContain("request 2 failed: 529 overloaded_error: Overloaded");
  expect(result.stderr).toContain("retry 2 of 3");
  expect(result.stderr).not.toContain("the provider request failed");

  // Each attempt is its own request event, with the hash of what went over the wire.
  expect(events("request").map((e) => e.index)).toEqual([1, 2, 3]);
  expect(events("request").map((e) => e.hash)).toEqual(fake.requests.map((r) => sha256(r.bytes)));
  await expectAllVerified(fake.requests.map((r) => r.bytes));

  const failed = events("request_failed");
  expect(failed.map((e) => [e.request, e.status, e.errorType, e.retryable, e.sent])).toEqual([
    [1, 429, "rate_limit_error", true, true],
    [2, 529, "overloaded_error", true, true],
  ]);
  const retries = events("request_retry");
  expect(retries.map((e) => [e.request, e.retry, e.of, e.waitFrom])).toEqual([
    [1, 1, 3, "retry-after"],
    [2, 2, 3, "backoff"],
  ]);
  // The retry-after asked for seven seconds; the test setting caps the wait.
  expect(retries[0].retryAfterMs).toBe(7000);
  expect(retries[0].waitMs).toBe(20);

  // A failure is recorded after its request and before the retry's request.
  const order = box.records()[0]!.filter((e) => ["request", "request_failed", "request_retry", "assistant_message"].includes(e.type)).map((e) => e.type);
  expect(order).toEqual(["request", "request_failed", "request_retry", "request", "request_failed", "request_retry", "request", "assistant_message"]);
});

test("a dropped connection is retried", async () => {
  fake.script(failure({ drop: true }), { chunks: ["Back."] });

  const result = await box.run(RUN, "hello\n", env);

  expect(result.stdout).toContain("Back.");
  expect(result.stderr).toContain("request 1 failed: the connection dropped");
  expect(fake.requests).toHaveLength(2);
  const [failed] = events("request_failed");
  expect(failed.status).toBeNull();
  expect(failed.retryable).toBe(true);
  await expectAllVerified(fake.requests.map((r) => r.bytes));
});

test("a passing failure that does not clear gives up after the configured number of retries", async () => {
  fake.script(...[1, 2, 3].map(() => failure({ status: 500, errorType: "api_error", errorMessage: "Internal server error" })));

  const result = await box.run(RUN, "hello\n", { ...env, QM_MAX_RETRIES: "2" });

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(3);
  expect(result.stderr).toContain("retry 2 of 2");
  expect(result.stderr).toContain("500 api_error: Internal server error");
  expect(result.stderr).toContain("gave up after 3 attempts");
  expect(result.stderr).toContain("may work later");
  expect(events("request_failed").map((e) => e.request)).toEqual([1, 2, 3]);
  expect(events("request_retry")).toHaveLength(2);
});

test("a rejected request prints the provider's reason and is not retried", async () => {
  fake.script(failure({ status: 401, errorType: "authentication_error", errorMessage: "invalid x-api-key" }), { chunks: ["Unused."] });

  const result = await box.run(RUN, "hello\n", env);

  expect(result.code).toBe(0);
  expect(fake.requests).toHaveLength(1);
  expect(result.stderr).toContain("401 authentication_error: invalid x-api-key");
  expect(result.stderr).toContain("credentials");
  expect(result.stderr).toContain("not retried");
  expect(result.stderr).not.toContain("Retrying");
  expect(result.stdout).not.toContain("Unused.");

  const [failed] = events("request_failed");
  expect([failed.request, failed.status, failed.retryable]).toEqual([1, 401, false]);
  expect(events("request_retry")).toHaveLength(0);
  await expectAllVerified(fake.requests.map((r) => r.bytes));
  // The key is still nowhere in the record.
  expect(JSON.stringify(box.records()[0])).not.toContain(KEY);
});

test("a rejected turn says it had no response instead of a zero cost, and its sentence ends once", async () => {
  // Real providers end their messages with a full stop (Copilot's and Codex's 400s did).
  fake.script(failure({ status: 400, errorType: "invalid_request_error", errorMessage: "The model is not supported." }), { chunks: ["Fine."] });

  const result = await box.run(RUN, "hello\nagain\n", env);

  expect(result.stderr).toContain("400 invalid_request_error: The model is not supported. ");
  expect(result.stderr).not.toContain("..");
  expect(result.stderr).toContain("turn 1 cost: none (no response)");
  expect(result.stderr).not.toContain("turn 1 cost: $0.000000");
  const [rejected, answered] = events("turn_usage");
  expect([rejected.requests, rejected.cost]).toEqual([0, null]);
  expect(answered.cost).not.toBeNull();
  // The rejected turn neither prices nor unprices the session.
  expect(result.stderr).toMatch(/session cost: \$\d+\.\d+ \(anthropic, USD\) over 2 turns/);

  const listing = await box.run(["sessions"]);
  expect(listing.stdout).not.toContain("price unknown");
  const table = await box.run(["cost", sessionId()]);
  expect(table.stdout).toMatch(/^\s*1\s+0\s+0\s+0\s+0\s+none \(no response\)$/m);
});

test("a session whose only turn was rejected shows no usage in qm sessions", async () => {
  fake.script(failure({ status: 400, errorType: "invalid_request_error", errorMessage: "nope" }));

  await box.run(RUN, "hello\n", env);

  const listing = await box.run(["sessions"]);
  expect(listing.stdout).toContain("no usage");
  expect(listing.stdout).not.toContain("0.000000");
  expect(listing.stdout).not.toContain("total:");
});

test("an unknown model is a rejection and names the model as the likely cause", async () => {
  fake.script(failure({ status: 404, errorType: "not_found_error", errorMessage: "model: claude-nope" }));

  const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-nope"], "hello\n", env);

  expect(fake.requests).toHaveLength(1);
  expect(result.stderr).toContain("404 not_found_error: model: claude-nope");
  expect(result.stderr).toContain("--model");
  expect(result.stderr).toContain("not retried");
});

test("a request larger than the context window says so, is not retried, and nothing is compacted", async () => {
  fake.script(
    failure({ status: 400, errorType: "invalid_request_error", errorMessage: "prompt is too long: 213456 tokens > 200000 maximum" }),
    { chunks: ["Second."] },
  );

  const result = await box.run(RUN, "too long\nnext\n", env);

  expect(fake.requests).toHaveLength(2);
  expect(result.stderr).toContain("prompt is too long: 213456 tokens > 200000 maximum");
  expect(result.stderr).toContain("context window");
  expect(result.stderr).toContain("Nothing was compacted");
  expect(events("request_failed")[0].contextTooLong).toBe(true);
  // The next request carries the whole history: nothing was summarised or dropped.
  expect(JSON.stringify(fake.requests[1]!.json.messages)).toContain("too long");
});

test("an unreachable provider names the host and says the request was not sent", async () => {
  // A port that was just freed, so nothing listens on it.
  const closed = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = closed.port;
  await closed.stop(true);

  const result = await box.run(RUN, "hello\n", { ...env, QM_ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, QM_MAX_RETRIES: "1" });

  expect(result.code).toBe(0);
  expect(result.stderr).toContain(`could not reach 127.0.0.1:${port}`);
  expect(result.stderr).toContain("was not sent");
  expect(result.stderr).toContain("retry 1 of 1");

  // Each attempt is still a request event that rebuilds and verifies, marked as never sent.
  const failed = events("request_failed");
  expect(failed.map((e) => [e.request, e.sent, e.retryable])).toEqual([
    [1, false, true],
    [2, false, true],
  ]);
  const requests = events("request");
  expect(requests.map((e) => e.index)).toEqual([1, 2]);
  for (const index of [1, 2]) {
    const reprinted = await box.run(["request", sessionId(), String(index)]);
    expect(reprinted.code).toBe(0);
    expect(reprinted.stderr).toContain("Verified");
  }
});

test("a reply cut off partway is reported as such, not retried, and the session carries on", async () => {
  fake.script({ chunks: ["Half a "], dropMidStream: true }, { chunks: ["Whole."] });

  const result = await box.run(RUN, "first\nsecond\n", env);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Half a ");
  expect(result.stdout).toContain("Whole.");
  expect(fake.requests).toHaveLength(2);
  expect(result.stderr).toContain("partway through the reply");
  expect(result.stderr).toContain("send the message again");
  expect(events("request_retry")).toHaveLength(0);
});

test("a stream that ends before any reply text says the request failed before the reply began", async () => {
  // Anthropic's message_start arrives (with its usage), then the connection drops before any text.
  fake.script({ chunks: [], dropMidStream: true }, { chunks: ["Whole."] });

  const result = await box.run(RUN, "first\nsecond\n", env);

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("the provider request failed before the reply began");
  expect(result.stderr).not.toContain("partway");
  expect(result.stderr).not.toContain("was not sent");
  expect(result.stdout).toContain("Whole.");
});

test("an older record whose rejected turn carries a zero cost reads as having no response", async () => {
  fake.script(failure({ status: 400, errorType: "invalid_request_error", errorMessage: "nope" }), { chunks: ["Fine."] });
  await box.run(RUN, "hello\nagain\n", env);
  const sessions = (await box.run(["sessions"])).stdout;
  const costs = (await box.run(["cost", sessionId()])).stdout;

  // Before ticket 15, a turn with no response was recorded with a zero cost rather than null.
  const file = box.recordFiles()[0]!;
  const lines = readFileSync(file, "utf8").split("\n").map((line) => {
    if (!line.trim()) return line;
    const event = JSON.parse(line);
    if (event.type === "turn_usage" && event.requests === 0) event.cost = { provider: "anthropic", unit: "USD", amount: 0 };
    return JSON.stringify(event);
  });
  writeFileSync(file, lines.join("\n"));
  expect(events("turn_usage")[0].cost).toEqual({ provider: "anthropic", unit: "USD", amount: 0 });

  expect((await box.run(["sessions"])).stdout).toBe(sessions);
  const oldCosts = (await box.run(["cost", sessionId()])).stdout;
  expect(oldCosts).toBe(costs);
  expect(oldCosts).toMatch(/^\s*1\s+0\s+0\s+0\s+0\s+none \(no response\)$/m);
});
