import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loginToFakeCodex, startFakeCodex, type FakeCodex } from "./fake-codex.ts";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Logins through `qm serve` (milestone four, ticket 11), for the app's
 * Providers screen: the engine's own flows against the fake login servers,
 * with nothing secret in any answer, every call in the network log, and the
 * credential store kept whole when the app and `qm login` write it at once.
 */

const KEY = "sk-ant-app-0000-pasted-not-real";

let box: Sandbox;
let copilot: FakeCopilot;
let codex: FakeCodex;
let core: Served | undefined;
/** Every answer the core gave in a test, to scan for secrets. */
let answers: string[];

beforeEach(() => {
  box = sandbox();
  copilot = startFakeCopilot();
  codex = startFakeCodex();
  answers = [];
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await copilot.stop();
  await codex.stop();
  box.cleanup();
});

const env = () => ({ ...copilot.env, ...codex.env, QM_NO_BROWSER: "1" });

async function call(path: string, method = "GET", body?: unknown): Promise<{ status: number; body: any }> {
  const response = await core!.api(path, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const text = await response.text();
  answers.push(text);
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

const providers = async () => (await call("/api/providers")).body.providers as any[];
const entry = async (name: string) => (await providers()).find((p) => p.name === name);

/** Poll the login's progress until it is no longer waiting. */
async function settled(name: string): Promise<any> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const { body } = await call(`/api/providers/${name}/login`);
    if (body.state !== "waiting") return body;
    if (Date.now() > deadline) throw new Error(`the ${name} login is still waiting`);
    await Bun.sleep(50);
  }
}

const credentials = () => JSON.parse(readFileSync(join(box.home, "credentials.json"), "utf8"));
const networkLog = () => {
  const path = join(box.home, "network.jsonl");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

function expectNoSecret(texts: string[], secrets: string[]) {
  const all = texts.join("\n");
  for (const secret of secrets) {
    expect(secret.length).toBeGreaterThan(5);
    expect(all).not.toContain(secret);
    expect(all).not.toContain(encodeURIComponent(secret));
  }
}

test("each provider is listed with its login method and whether it is logged in", async () => {
  core = await serve(box, env());
  expect(await providers()).toEqual([
    { name: "anthropic", login: "qm login anthropic", method: "key", loggedIn: false, flow: null },
    { name: "copilot", login: "qm login copilot", method: "device-code", loggedIn: false, flow: null },
    { name: "codex", login: "qm login codex", method: "browser", loggedIn: false, flow: null },
    { name: "openrouter", login: "qm login openrouter", method: "key", loggedIn: false, flow: null },
    { name: "opencode", login: "qm login opencode", method: "key", loggedIn: false, flow: null },
    { name: "opencode-go", login: "qm login opencode-go", method: "key", loggedIn: false, flow: null },
  ]);
  expect((await call("/api/providers/openai/login", "POST")).status).toBe(404);
  expect((await call("/api/providers/copilot/login")).status).toBe(404);
});

test("catalogue providers keep separate keys and list usable model IDs without a paid request", async () => {
  core = await serve(box, env());
  for (const provider of ["openrouter", "opencode", "opencode-go"]) {
    const base = "/api/providers/" + provider;
    expect((await call(base + "/login", "POST")).body.method).toBe("key");
    expect((await call(base + "/login/paste", "POST", { text: KEY + provider })).body.state).toBe("done");
    expect(credentials()[provider].key).toBe(KEY + provider);
    const response = await call(base + "/models", "GET");
    expect(response.status).toBe(200);
    expect(response.body.models.length).toBeGreaterThan(0);
    expect(response.body.models[0].contextWindows[0].tokens).toBeGreaterThan(0);
    if (provider === "openrouter") expect(response.body.models.some((m: { id: string }) => m.id.includes("/"))).toBe(true);
  }
});

test("Anthropic: a pasted key is stored and never sent back; logout removes it", async () => {
  core = await serve(box, env());
  const started = await call("/api/providers/anthropic/login", "POST");
  expect(started.status).toBe(200);
  expect(started.body).toMatchObject({ provider: "anthropic", method: "key", state: "waiting", show: { kind: "key" } });

  expect((await call("/api/providers/anthropic/login/paste", "POST", { text: "   " })).status).toBe(400);
  const pasted = await call("/api/providers/anthropic/login/paste", "POST", { text: `  ${KEY}\n` });
  expect(pasted.status).toBe(200);
  expect(pasted.body.state).toBe("done");
  expect(credentials().anthropic).toEqual({ kind: "api-key", key: KEY });
  expect(await entry("anthropic")).toMatchObject({ loggedIn: true, flow: { state: "done" } });
  // A second paste finds no login waiting.
  expect((await call("/api/providers/anthropic/login/paste", "POST", { text: KEY })).status).toBe(409);

  // The key works: the models listing no longer answers 409.
  expect((await call("/api/providers/anthropic/models")).status).toBe(200);

  expect((await call("/api/providers/anthropic/logout", "POST")).body).toEqual({ provider: "anthropic", removed: true });
  expect((await call("/api/providers/anthropic/logout", "POST")).body).toEqual({ provider: "anthropic", removed: false });
  expect(credentials().anthropic).toBeUndefined();
  expect((await entry("anthropic")).loggedIn).toBe(false);

  expectNoSecret(answers, [KEY]);
  expect(networkLog()).not.toContain(KEY);
  await core.stop();
  const stderr = await new Response(core.child.stderr).text();
  core = undefined;
  expect(stderr).not.toContain(KEY);
});

test("Copilot: the device code and address are shown, the core waits for approval, and every call is in the network log", async () => {
  copilot.pendingPolls = 3;
  core = await serve(box, env());
  const started = await call("/api/providers/copilot/login", "POST");
  expect(started.body).toMatchObject({
    provider: "copilot",
    method: "device-code",
    state: "waiting",
    show: { kind: "device-code", userCode: copilot.userCode, verificationUri: "https://github.com/login/device" },
  });
  expect(Object.keys(started.body.show).sort()).toEqual(["kind", "userCode", "verificationUri"]);

  const done = await settled("copilot");
  expect(done.state).toBe("done");
  expect(done.show).toBeUndefined();
  expect(await entry("copilot")).toMatchObject({ loggedIn: true });
  expect(credentials().copilot.githubToken).toBe(copilot.githubToken);
  expect((await call("/api/providers/copilot/models")).status).toBe(200);

  // Every call the login made is in the network log, as qm login's are.
  const { body: network } = await call("/api/network");
  const calls = network.entries.reverse().map((e: any) => `${e.provider} ${e.feature} ${new URL(e.url).pathname}`);
  expect(calls.slice(0, 2)).toEqual(["copilot login /login/device/code", "copilot login /login/oauth/access_token"]);
  expect(calls).toContain("copilot token exchange /copilot_internal/v2/token");
  expect(calls.filter((c: string) => c.endsWith("/login/oauth/access_token"))).toHaveLength(copilot.hits("/login/oauth/access_token").length);

  // The user code is shown on purpose; nothing else of the flow is.
  expectNoSecret(answers, [copilot.githubToken, copilot.deviceCode, ...copilot.copilotTokens]);
  expectNoSecret([networkLog()], [copilot.githubToken, copilot.deviceCode, copilot.userCode, ...copilot.copilotTokens]);

  expect((await call("/api/providers/copilot/logout", "POST")).body.removed).toBe(true);
  expect((await entry("copilot")).loggedIn).toBe(false);
});

test("Copilot: a refused approval fails the flow with GitHub's reason; Cancel stops a waiting one", async () => {
  copilot.denyWith = "access_denied";
  core = await serve(box, env());
  await call("/api/providers/copilot/login", "POST");
  const failed = await settled("copilot");
  expect(failed.state).toBe("failed");
  expect(failed.error).toContain("access_denied");

  copilot.denyWith = undefined;
  copilot.pendingPolls = 1_000;
  await call("/api/providers/copilot/login", "POST");
  const cancelled = await call("/api/providers/copilot/login/cancel", "POST");
  expect(cancelled.body.state).toBe("cancelled");
  const polls = copilot.hits("/login/oauth/access_token").length;
  await Bun.sleep(300);
  expect(copilot.hits("/login/oauth/access_token").length).toBe(polls);
  expect((await entry("copilot")).loggedIn).toBe(false);
});

test("Codex: the core serves the callback the browser comes back to", async () => {
  core = await serve(box, env());
  const started = await call("/api/providers/codex/login", "POST");
  expect(started.body).toMatchObject({ provider: "codex", method: "browser", state: "waiting", show: { kind: "browser", listening: true, opened: false } });
  const { url, callback } = started.body.show;
  expect(url.startsWith(`${codex.url}/oauth/authorize?`)).toBe(true);
  expect(new URL(url).searchParams.get("redirect_uri")).toBe(callback);

  // The browser signs in and is sent back to the core's callback.
  const back = (await fetch(url, { redirect: "manual" })).headers.get("location")!;
  expect(back.startsWith(callback)).toBe(true);
  const page = await fetch(back);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("Signed in to Codex");

  expect((await settled("codex")).state).toBe("done");
  expect(credentials().codex.accountId).toBe(codex.accountId);
  expect(await entry("codex")).toMatchObject({ loggedIn: true });

  const { body: network } = await call("/api/network");
  expect(network.entries.map((e: any) => `${e.provider} ${e.feature} ${new URL(e.url).pathname}`)).toContain("codex login /oauth/token");
  expectNoSecret(answers, [codex.accountId, ...codex.accessTokens, ...codex.refreshTokens, ...codex.codes]);
  expectNoSecret([networkLog()], [codex.accountId, ...codex.accessTokens, ...codex.refreshTokens, ...codex.codes]);
});

test("Codex: the address the browser ended on, pasted, finishes the login; Cancel closes the callback", async () => {
  core = await serve(box, env());
  const { body: first } = await call("/api/providers/codex/login", "POST");
  const back = (await fetch(first.show.url, { redirect: "manual" })).headers.get("location")!;
  expect((await call("/api/providers/codex/login/paste", "POST", { text: "not an address" })).status).toBe(400);
  const pasted = await call("/api/providers/codex/login/paste", "POST", { text: back });
  expect(pasted.body.state).toBe("done");
  expect((await entry("codex")).loggedIn).toBe(true);

  // A second login, cancelled: its callback stops listening.
  const { body: second } = await call("/api/providers/codex/login", "POST");
  expect(second.state).toBe("waiting");
  expect((await call("/api/providers/codex/login/cancel", "POST")).body.state).toBe("cancelled");
  let reached = true;
  try {
    await fetch(second.show.callback);
  } catch {
    reached = false;
  }
  expect(reached).toBe(false);
  expectNoSecret(answers, [codex.accountId, ...codex.accessTokens, ...codex.refreshTokens, ...codex.codes]);
});

test("the app and qm login writing credentials.json at once never corrupt it or lose another provider's login", async () => {
  core = await serve(box, env());
  const keys = Array.from({ length: 6 }, (_, i) => `sk-ant-race-${i}-0000-not-real`);
  // A Copilot login in the app, Anthropic keys from the app and from the command line, all at once.
  await call("/api/providers/copilot/login", "POST");
  const fromApp = (async () => {
    for (const key of keys.slice(0, 3)) {
      await call("/api/providers/anthropic/login", "POST");
      expect((await call("/api/providers/anthropic/login/paste", "POST", { text: key })).body.state).toBe("done");
    }
  })();
  const fromTerminal = keys.slice(3).map((key) => box.run(["login", "anthropic"], `${key}\n`));
  const codexInTerminal = loginToFakeCodex(box, codex, "callback", { QM_NO_BROWSER: "1" });
  const results = await Promise.all(fromTerminal);
  for (const result of results) expect(result.code).toBe(0);
  await fromApp;
  expect((await codexInTerminal).code).toBe(0);
  expect((await settled("copilot")).state).toBe("done");

  const stored = credentials();
  expect(keys).toContain(stored.anthropic.key);
  expect(stored.copilot.kind).toBe("copilot");
  expect(stored.codex.kind).toBe("codex");
  // No temporary file or lock is left behind.
  expect(readdirSync(box.home).filter((f) => f.startsWith("credentials.json")).sort()).toEqual(["credentials.json"]);
});
