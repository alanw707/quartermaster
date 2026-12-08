import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { follow, loginToFakeCodex, startFakeCodex, type FakeCodex } from "./fake-codex.ts";
import { failure, startFakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * Codex through a ChatGPT sign-in (ADR-0007): the browser login, the access
 * token's renewal, Pi's retries standing in for qm's, the prompt cache key
 * and notional cost. The core scenarios are in providers.test.ts.
 */

// gpt-5.4 in prices/codex.json: $2.50 input, $15 output, $0.25 cached-read per million tokens.
const RUN = ["run", "--provider", "codex", "--model", "gpt-5.4"];
const RESPONSES = "/codex/responses";

let fake: FakeCodex;
let box: Sandbox;

beforeEach(() => {
  fake = startFakeCodex();
  box = sandbox();
});

afterEach(async () => {
  fake.chat.release();
  expect(fake.websocketUpgrades).toBe(0);
  await fake.stop();
  box.cleanup();
});

const qm = (args: string[], stdin = "", env: Record<string, string> = {}) => box.run(args, stdin, { ...fake.env, ...env });
const login = async () => {
  const result = await loginToFakeCodex(box, fake);
  expect(result.code).toBe(0);
  return result;
};
const events = (type: string) => box.records()[0]!.filter((e) => e.type === type) as any[];
const sessionId = () => basename(box.recordFiles()[0]!, ".jsonl");
const store = () => JSON.parse(readFileSync(join(box.home, "credentials.json"), "utf8"));
const secrets = () => [fake.accountId, ...fake.accessTokens, ...fake.refreshTokens, ...fake.codes];

function expectNoSecrets(...texts: string[]) {
  for (const text of texts) {
    for (const secret of secrets()) expect(text).not.toContain(secret);
    expect(text).not.toContain("fakesecretsignature");
  }
}

// ------------------------------------------------------------------ login

test("login prints the sign-in address, finishes when the browser returns to the local callback, and stores the login", async () => {
  const result = await login();

  const authorize = new URL(result.authorize);
  expect(authorize.pathname).toBe("/oauth/authorize");
  const q = authorize.searchParams;
  expect(q.get("client_id")).toBe("app_EMoamEEZ73f0CkXaXp7hrann");
  expect(q.get("scope")).toBe("openid profile email offline_access");
  expect(q.get("code_challenge_method")).toBe("S256");
  expect(q.get("originator")).toBe("pi");
  expect(q.get("codex_cli_simplified_flow")).toBe("true");
  expect(q.get("redirect_uri")).toMatch(/^http:\/\/localhost:\d+\/auth\/callback$/);
  expect(result.page!.status).toBe(200);
  expect(await result.page!.text()).toContain("Signed in");
  expect(result.stdout).toContain("Logged in to Codex.");
  expect(result.stdout).toContain("not an approved OpenAI partner");

  const saved = store().codex;
  expect(saved).toMatchObject({ kind: "codex", accessToken: fake.accessTokens[0], refreshToken: fake.refreshTokens[0], accountId: fake.accountId });
  expect(fake.hits("/oauth/token")).toHaveLength(1);
  expectNoSecrets(result.stdout, result.stderr);
});

test("when the browser cannot reach the callback, pasting the address it ended on completes the login", async () => {
  const result = await loginToFakeCodex(box, fake, "paste");

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("paste the address");
  expect(result.stdout).toContain("Logged in to Codex.");
  expect(store().codex.accountId).toBe(fake.accountId);
  expectNoSecrets(result.stdout, result.stderr);
});

test("pasting the code alone completes the login too", async () => {
  const child = box.spawn(["login", "codex"], fake.env);
  const out = follow(child.stdout);
  const [authorize] = await out.match(/http:\/\/localhost:\d+\/oauth\/authorize\S+/);
  const back = new URL((await fetch(authorize!, { redirect: "manual" })).headers.get("location")!);
  child.stdin.write(`${back.searchParams.get("code")}\n`);
  child.stdin.end();

  expect(await child.exited).toBe(0);
  await out.finished;
  expect(store().codex.kind).toBe("codex");
});

test("a pasted address from another sign-in is refused and nothing is stored", async () => {
  const child = box.spawn(["login", "codex"], fake.env);
  const out = follow(child.stdout);
  const err = follow(child.stderr);
  await out.match(/oauth\/authorize/);
  child.stdin.write("http://localhost:1455/auth/callback?code=ac_other&state=not-this-one\n");
  child.stdin.end();

  expect(await child.exited).toBe(1);
  await Promise.all([out.finished, err.finished]);
  expect(err.text).toContain("not from the sign-in this login started");
  expect(existsSync(join(box.home, "credentials.json"))).toBe(false);
  expect(fake.hits("/oauth/token")).toHaveLength(0);
});

test("a sign-in cancelled in the browser fails with OpenAI's reason", async () => {
  fake.denyWith = "access_denied";
  const result = await loginToFakeCodex(box, fake);

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("the sign-in failed: The user cancelled the sign-in.");
  expect(existsSync(join(box.home, "credentials.json"))).toBe(false);
});

test("logout codex removes the login, and says so when there is none", async () => {
  await login();

  const first = await qm(["logout", "codex"]);
  const second = await qm(["logout", "codex"]);

  expect(first.stdout).toContain("Logged out of Codex");
  expect(store().codex).toBeUndefined();
  expect(second.stdout).toContain("Not logged in to Codex");
});

test("models codex lists Pi's Codex models with their context limits, without a login", async () => {
  const result = await qm(["models", "codex"]);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Pi's model table");
  expect(result.stdout).toMatch(/gpt-5\.1\s+272000\s+128000/);
  expect(result.stdout).toMatch(/gpt-5\.3-codex-spark\s+128000\s+128000/);
  expect(result.stdout).toMatch(/gpt-5\.5\s+272000\s+128000/);
  expect(result.stdout.trim().split("\n").filter((line) => line.startsWith("gpt-"))).toHaveLength(10);
  expect(fake.requests).toHaveLength(0);
});

test("help names the Codex commands", async () => {
  const result = await qm(["help"]);
  expect(result.stdout).toContain("qm login codex");
  expect(result.stdout).toContain("qm models [copilot | codex]");
  expect(result.stdout).toMatch(/qm run .*codex/);
});

// --------------------------------------------------------------- sessions

test("a session refuses to start before logging in to Codex, and says how", async () => {
  const result = await qm(RUN, "hi\n");

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("not logged in to Codex. Run: qm login codex");
  expect(box.recordFiles()).toHaveLength(0);
});

test("each turn is costed in notional dollars, labelled notional, and the record says so", async () => {
  await login();
  fake.chat.script({ chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 300 } }, { chunks: ["Two."], usage: { input: 1000, output: 200, cacheRead: 300 } });

  const result = await qm(RUN, "first\nsecond\n");

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("turn 1 cost: $0.005575 (codex, USD, notional)\n");
  expect(result.stderr).toContain("session cost: $0.011150 (codex, USD, notional) over 2 turns\n");
  expect(result.stderr).toContain("context: 1,500 of 272,000 tokens");
  const [turn] = events("turn_usage");
  expect(turn.notional).toBe(true);
  expect(turn.cost).toMatchObject({ provider: "codex", unit: "USD", notional: true });
  expect(turn.price).toMatchObject({ unit: "USD", input: 2.5, output: 15, cacheRead: 0.25, notional: true });
  expect(events("session_start")[0]).toMatchObject({ provider: "codex", wire: "openai-codex-responses", contextLimit: { tokens: 272000 } });
});

test("notional cost is never added to real cost in qm sessions, and stays labelled in qm cost", async () => {
  await login();
  fake.chat.script({ chunks: ["Codex."], usage: { input: 1000, output: 200, cacheRead: 300 } });
  await qm(RUN, "hi\n");
  // A real-cost session in dollars beside it.
  const anthropic = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    anthropic.script({ chunks: ["Claude."], usage: { input: 1000, output: 200 } });
    await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], "hi\n", { QM_ANTHROPIC_BASE_URL: anthropic.url });
  } finally {
    await anthropic.stop();
  }

  const list = await qm(["sessions"]);
  const totals = list.stdout.split("\n").filter((line) => line.startsWith("total:"));
  expect(totals).toContain("total: $0.005575 (codex, USD, notional) over 1 session");
  expect(totals.some((line) => line.includes("(anthropic, USD)"))).toBe(true);
  expect(totals).toHaveLength(2);

  const codexId = box.recordFiles().map((f) => basename(f, ".jsonl")).find((id) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").includes('"provider":"codex"'))!;
  const table = await qm(["cost", codexId]);
  expect(table.stdout).toMatch(/total .* \$0\.005575 \(codex, USD, notional\)/);
});

test("the prompt cache key is the qm session id, the same for every request of the session", async () => {
  await login();
  fake.chat.script({ chunks: ["One."] }, { chunks: ["Two."] });

  await qm(RUN, "first\nsecond\n");

  expect(fake.chat.requests).toHaveLength(2);
  for (const request of fake.chat.requests) expect(request.json.prompt_cache_key).toBe(sessionId());
});

test("the account id header goes over the wire but not into the record; every request is plain HTTP and verifies", async () => {
  await login();
  fake.chat.script({ chunks: ["Hi."] });

  const result = await qm(RUN, "hi\n");

  expect(result.code).toBe(0);
  const sent = fake.chat.requests[0]!.headers;
  expect(sent["chatgpt-account-id"]).toBe(fake.accountId);
  expect(sent["accept"]).toBe("text/event-stream");
  const [request] = events("request");
  expect(Object.keys(request.headers)).not.toContain("chatgpt-account-id");
  expect(Object.keys(request.headers)).not.toContain("authorization");
  expect(request.url).toBe(`${fake.url}${RESPONSES}`);
  const record = readFileSync(box.recordFiles()[0]!, "utf8");
  expectNoSecrets(record, result.stdout, result.stderr);
  const reprinted = await qm(["request", sessionId(), "1"]);
  expect(reprinted.stderr).toContain("Verified");
});

test("an access token near its expiry is renewed with the refresh token before the request", async () => {
  fake.tokenLifetimeSeconds = 60; // inside the five-minute margin, so it counts as expiring
  await login();
  fake.tokenLifetimeSeconds = 3600;
  fake.chat.script({ chunks: ["Fresh."] });

  const result = await qm(RUN, "hi\n");

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Fresh.");
  // Login, then one renewal; the new token was good for the request, so no 401.
  expect(fake.hits("/oauth/token")).toHaveLength(2);
  expect(fake.hits(RESPONSES)).toHaveLength(1);
  expect(fake.chat.requests[0]!.headers.authorization).toBe(`Bearer ${fake.accessTokens[1]}`);
  // The renewal is kept out of the record and the stored login moves on to the rotated refresh token.
  expect(events("request")).toHaveLength(1);
  expect(store().codex.refreshToken).toBe(fake.refreshTokens[1]);
});

test("an access token refused mid-session is renewed once and the request sent again, not counted as a retry", async () => {
  await login();
  fake.revokeTokens();
  fake.chat.script({ chunks: ["After renewal."] });

  const result = await qm(RUN, "hi\n");

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("After renewal.");
  expect(result.stderr).toContain("request 1 failed: 401");
  expect(result.stderr).toContain("renewed it and sending again (not counted as a retry)");
  expect(events("request_failed").map((e) => [e.request, e.status])).toEqual([[1, 401]]);
  expect(events("request_retry").map((e) => [e.request, e.retry, e.waitFrom])).toEqual([[1, null, "renewed-token"]]);
  expect(events("request")).toHaveLength(2);
  expectNoSecrets(readFileSync(box.recordFiles()[0]!, "utf8"), result.stderr);
});

test("a login OpenAI no longer accepts ends the turn with advice, and Pi does not send it again", async () => {
  await login();
  fake.revokeTokens();
  fake.refuseRefresh = true;
  fake.chat.script({ chunks: ["never"] });

  const result = await qm(RUN, "hi\n");

  expect(result.stderr).toContain("OpenAI no longer accepts the stored Codex login");
  expect(result.stderr).toContain("was rejected");
  expect(result.stderr).toContain("It was not retried");
  // One request: neither qm nor Pi's own retry loop sent it again.
  expect(fake.hits(RESPONSES)).toHaveLength(1);
  expect(events("request_failed")).toHaveLength(1);
});

test("Pi's retries stand in for qm's: at most four attempts, each recorded, none sent twice by both layers", async () => {
  await login();
  const busy = failure({ status: 503, errorType: "server_error", errorMessage: "Service unavailable" });
  fake.chat.script(busy, busy, busy, busy, { chunks: ["never"] });

  // qm's own retry settings would allow 3 more per attempt; they must not apply here.
  const result = await qm(RUN, "hi\n", { QM_RETRY_BASE_MS: "1", QM_RETRY_MAX_WAIT_MS: "20" });

  expect(fake.hits(RESPONSES)).toHaveLength(4);
  expect(events("request")).toHaveLength(4);
  expect(events("request_failed").map((e) => [e.request, e.status, e.retryable])).toEqual([
    [1, 503, true],
    [2, 503, true],
    [3, 503, true],
    [4, 503, true],
  ]);
  expect(events("request_retry").map((e) => [e.request, e.retry, e.of, e.waitMs, e.by])).toEqual([
    [1, 1, 3, 1000, "pi"],
    [2, 2, 3, 2000, "pi"],
    [3, 3, 3, 4000, "pi"],
  ]);
  expect(result.stderr).toContain("the provider layer (pi) retries in 1.0s (retry 1 of 3)");
  expect(result.stderr).toContain("gave up after 4 attempts");
}, 30_000);

test("a rejected request is neither retried by qm nor by Pi", async () => {
  await login();
  fake.chat.script(failure({ status: 400, errorType: "invalid_request_error", errorMessage: "Unsupported parameter" }), { chunks: ["never"] });

  const result = await qm(RUN, "hi\n");

  expect(fake.hits(RESPONSES)).toHaveLength(1);
  expect(result.stderr).toContain("request 1 was rejected: 400 invalid_request_error: Unsupported parameter");
  expect(events("request_retry")).toHaveLength(0);
});

test("a failure Pi gives up on by itself (a named usage limit) is recorded as final, with no retry announced", async () => {
  await login();
  fake.chat.script(failure({ status: 529, errorType: "usage_limit_reached", errorMessage: "The usage limit has been reached" }), { chunks: ["never"] });

  const result = await qm(RUN, "hi\n");

  expect(fake.hits(RESPONSES)).toHaveLength(1);
  expect(result.stderr).toContain("request 1 was rejected: 529 usage_limit_reached");
  expect(result.stderr).not.toContain("retries in");
  expect(events("request_failed")[0]).toMatchObject({ status: 529, retryable: false });
  expect(events("request_retry")).toHaveLength(0);
});
