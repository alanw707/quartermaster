import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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

test("models codex reads the backend's listing for the account, leaves out hidden models, and gives each context limit", async () => {
  await login();

  const result = await qm(["models", "codex"]);

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Codex backend's listing");
  expect(result.stdout).toMatch(/gpt-6\.2-sol\s+500000/);
  expect(result.stdout).toMatch(/gpt-6-luna\s+272000/);
  expect(result.stdout).toMatch(/gpt-5\.6-luna\s+272000/);
  // Hidden entries are left out; Pi's stale table plays no part.
  for (const absent of ["gpt-reserve", "codex-auto-review", "gpt-5.4", "gpt-5.1"]) expect(result.stdout).not.toContain(absent);
  // In the backend's priority order.
  expect(result.stdout.indexOf("gpt-6.2-sol")).toBeLessThan(result.stdout.indexOf("gpt-5.6-luna"));

  const [listing] = fake.hits("/codex/models");
  expect(listing!.method).toBe("GET");
  const version = new URLSearchParams(listing!.search).get("client_version")!;
  expect(version.split(".").map(Number)[1]).toBeGreaterThanOrEqual(200);
  expect(listing!.headers.originator).toBe("pi");
  expect(listing!.headers.authorization).toBe(`Bearer ${fake.accessTokens.at(-1)}`);
  expect(listing!.headers["chatgpt-account-id"]).toBe(fake.accountId);
  expectNoSecrets(result.stdout, result.stderr);
});

test("models codex before logging in says how to log in and contacts nothing", async () => {
  const result = await qm(["models", "codex"]);

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("not logged in to Codex. Run: qm login codex");
  expect(fake.requests).toHaveLength(0);
});

test("a session takes the model's context limit from the listing, and the listing call stays out of the record", async () => {
  await login();
  fake.chat.script({ chunks: ["Hi."], usage: { input: 1000, output: 200 } });

  // gpt-6.2-sol is not in Pi's table: before, its limit was Pi's guess of 272,000.
  const result = await qm(["run", "--provider", "codex", "--model", "gpt-6.2-sol"], "hi\n");

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("context: 1,200 of 500,000 tokens");
  expect(events("session_start")[0].contextLimit).toEqual({ tokens: 500000, source: "Codex model listing: context_window" });
  expect(fake.hits("/codex/models")).toHaveLength(1);
  expect(events("request")).toHaveLength(1);
  expect(JSON.stringify(box.records()[0])).not.toContain("/codex/models");
});

test("a model the listing does not have is still passed through, with its limit unknown to the listing", async () => {
  await login();
  fake.chat.script({ chunks: ["Hi."] });

  const result = await qm(["run", "--provider", "codex", "--model", "gpt-unlisted"], "hi\n");

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Hi.");
  expect(events("session_start")[0].contextLimit).toBeUndefined();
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
  fake.chat.script({ chunks: ["Before."] }, { chunks: ["After renewal."] });

  // Revoked between turns, after the session has read the model listing.
  const child = box.spawn(RUN, fake.env);
  const out = follow(child.stdout);
  const stderr = new Response(child.stderr).text();
  child.stdin.write("first\n");
  child.stdin.flush();
  await out.match(/Before./);
  fake.revokeTokens();
  child.stdin.write("second\n");
  child.stdin.end();
  expect(await child.exited).toBe(0);
  await out.finished;
  const err = await stderr;

  expect(out.text).toContain("After renewal.");
  expect(err).toContain("request 2 failed: 401");
  expect(err).toContain("renewed it and sending again (not counted as a retry)");
  expect(events("request_failed").map((e) => [e.request, e.status])).toEqual([[2, 401]]);
  expect(events("request_retry").map((e) => [e.request, e.retry, e.waitFrom])).toEqual([[2, null, "renewed-token"]]);
  expect(events("request")).toHaveLength(3);
  expectNoSecrets(readFileSync(box.recordFiles()[0]!, "utf8"), err);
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

test("a rejected turn shows no usage rather than a zero notional cost, and its sentence ends once", async () => {
  // As milestone one's real run saw it on Codex: the message ends with a full stop.
  await login();
  fake.chat.script(failure({ status: 400, errorType: "invalid_request_error", errorMessage: "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account." }));

  const result = await qm(RUN, "hi\n");

  expect(result.stderr).toContain("with a ChatGPT account. ");
  expect(result.stderr).not.toContain("..");
  expect(result.stderr).toContain("turn 1 cost: none (no response)\n");
  expect(result.stderr).toContain("session cost: no usage over 1 turn");
  expect(result.stderr).not.toContain("$0.000000");
  expect(events("turn_usage")[0].cost).toBeNull();
  const listing = await qm(["sessions"]);
  expect(listing.stdout).toContain("no usage");
  expect(listing.stdout).not.toContain("total:");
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

test("a request that fails before it is sent says so, not that the reply was cut off", async () => {
  await login();
  // A stored access token without the account id claim: Pi refuses it before
  // sending anything (as it did with base64url tokens before the patch).
  const credentials = store();
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
  credentials.codex.accessToken = `e30.${payload}.sig`;
  // The backend would take it (the model listing is read with it); only Pi cannot.
  fake.trustToken(credentials.codex.accessToken, Math.floor(Date.now() / 1000) + 3600);
  writeFileSync(join(box.home, "credentials.json"), JSON.stringify(credentials));

  const result = await qm(RUN, "hi\n");

  expect(fake.hits(RESPONSES)).toHaveLength(0);
  expect(events("request")).toHaveLength(0);
  expect(result.stderr).toContain("the provider request was not sent");
  expect(result.stderr).toContain("accountId");
  expect(result.stderr).not.toContain("partway");
});

test("a request that fails before it is sent, on the step after a tool call, says it was not sent", async () => {
  await login();
  // The tool call lets the stored access token lapse, and OpenAI refuses to
  // renew it, so the second request of the turn is never made.
  fake.refuseRefresh = true;
  const credentials = join(box.home, "credentials.json");
  const command =
    `$c = Get-Content -Raw -Path '${credentials}' | ConvertFrom-Json; $c.codex.expiresAt = 0; ` +
    `$c | ConvertTo-Json -Depth 10 | Set-Content -Path '${credentials}'`;
  fake.chat.script({ chunks: [], toolUse: { id: "call_s1", name: "shell", input: { command } } }, { chunks: ["never"] });

  const result = await qm(RUN, "lapse the token\ny\n");

  expect(store().codex.expiresAt).toBe(0);
  expect(fake.hits(RESPONSES)).toHaveLength(1);
  expect(events("request")).toHaveLength(1);
  expect(result.stderr).toContain("the provider request was not sent");
  expect(result.stderr).toContain("OpenAI no longer accepts the stored Codex login");
  expect(result.stderr).not.toContain("partway");
  expect(result.stderr).not.toContain("before the reply began");
});
