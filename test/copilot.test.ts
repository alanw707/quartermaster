import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";
import { sandbox, type Sandbox } from "./harness.ts";

const TOKEN_PATH = "/copilot_internal/v2/token";

let fake: FakeCopilot;
let box: Sandbox;

beforeEach(() => {
  fake = startFakeCopilot();
  box = sandbox();
});

afterEach(async () => {
  await fake.stop();
  box.cleanup();
});

const qm = (...args: string[]) => box.run(args, "", fake.env);
const store = () => readFileSync(join(box.home, "credentials.json"), "utf8");

/** Fails if any secret the fake has handed out shows up in what was printed. */
function expectNoSecrets(...results: { stdout: string; stderr: string }[]) {
  for (const { stdout, stderr } of results) {
    for (const secret of [fake.githubToken, fake.deviceCode, ...fake.copilotTokens]) {
      expect(stdout).not.toContain(secret);
      expect(stderr).not.toContain(secret);
    }
    expect(stdout + stderr).not.toContain("secretsignature");
  }
}

test("login shows the device code and address, waits for approval and confirms", async () => {
  const result = await qm("login", "copilot");

  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  expect(result.stdout).toContain(fake.userCode);
  expect(result.stdout).toContain("https://github.com/login/device");
  expect(result.stdout).toContain("Logged in to Copilot");
  // It kept polling while approval was pending, then exchanged the login once.
  expect(fake.hits("/login/oauth/access_token")).toHaveLength(fake.pendingPolls + 1);
  expect(fake.hits(TOKEN_PATH)).toHaveLength(1);
  expectNoSecrets(result);
});

test("the login is kept in the same credential store as the API key", async () => {
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  await qm("login", "copilot");

  const saved = JSON.parse(store());
  expect(saved.anthropic.key).toBe("sk-ant-test-0000-not-a-real-key");
  expect(saved.copilot.kind).toBe("copilot");
  expect(saved.copilot.githubToken).toBe(fake.githubToken);
});

test("a second run lists models without logging in again", async () => {
  await qm("login", "copilot");
  const result = await qm("models");

  expect(result.code).toBe(0);
  expect(fake.hits("/login/device/code")).toHaveLength(1);
  // The short-lived token from login is still good, so it is not exchanged again.
  expect(fake.hits(TOKEN_PATH)).toHaveLength(1);
  expect(fake.hits("/models")).toHaveLength(1);
  expectNoSecrets(result);
});

test("models lists each chat model with the limits Copilot reports", async () => {
  await qm("login", "copilot");
  const result = await qm("models");

  expect(result.code).toBe(0);
  expect(result.stdout).toMatch(/claude-sonnet-4\.5\s+144000\s+128000\s+16000/);
  expect(result.stdout).toMatch(/gpt-5\s+264000\s+128000\s+64000/);
  expect(result.stdout).not.toContain("text-embedding-3-small");

  // The limits are read at runtime, not from a built-in table.
  fake.models = [{ id: "brand-new-model", contextWindow: 77777, maxPrompt: 55555 }];
  const later = await qm("models");
  expect(later.stdout).toMatch(/brand-new-model\s+77777\s+55555\s+unknown/);
  expect(later.stdout).not.toContain("claude-sonnet-4.5");
});

test("models lists what the picker hides, with each model's policy", async () => {
  // Shaped like the real listing: every entry has model_picker_enabled false,
  // and a model may need enabling in the account's Copilot settings first.
  fake.models = [
    { id: "claude-haiku-4.5", contextWindow: 200000, maxPrompt: 128000, maxOutput: 32000, policy: "enabled" },
    { id: "claude-opus-5.5", contextWindow: 328000, maxPrompt: 200000, maxOutput: 128000, policy: "disabled" },
    { id: "gpt-4.1", contextWindow: 128000, maxPrompt: 128000, maxOutput: 16384 },
    { id: "text-embedding-3-small", type: "embeddings" },
  ];
  await qm("login", "copilot");
  const result = await qm("models");

  expect(result.code).toBe(0);
  expect(result.stdout).toMatch(/claude-haiku-4\.5\s+200000\s+128000\s+32000\s+enabled/);
  expect(result.stdout).toMatch(/claude-opus-5\.5\s+328000\s+200000\s+128000\s+disabled/);
  expect(result.stdout).toMatch(/gpt-4\.1\s+128000\s+128000\s+16384\s*$/m);
  expect(result.stdout).not.toContain("text-embedding-3-small");
});

test("an expired short-lived token is renewed without asking the developer", async () => {
  fake.tokenLifetimeSeconds = -60;
  await qm("login", "copilot");
  fake.tokenLifetimeSeconds = 1800;

  const result = await qm("models");

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("claude-sonnet-4.5");
  expect(fake.hits("/login/device/code")).toHaveLength(1);
  expect(fake.hits(TOKEN_PATH)).toHaveLength(2);
  expect(fake.hits("/models")).toHaveLength(1);
  expect(fake.hits("/models")[0]!.headers.authorization).toBe(`Bearer ${fake.copilotTokens[1]}`);
  expectNoSecrets(result);

  // The renewed token is stored, so the next run does not renew again.
  await qm("models");
  expect(fake.hits(TOKEN_PATH)).toHaveLength(2);
});

test("logout removes the Copilot credentials and leaves other providers alone", async () => {
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  await qm("login", "copilot");

  const result = await qm("logout", "copilot");

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Logged out of Copilot");
  expect(store()).not.toContain(fake.githubToken);
  expect(store()).not.toContain(fake.copilotTokens[0]!);
  expect(JSON.parse(store()).copilot).toBeUndefined();
  expect(JSON.parse(store()).anthropic.key).toBe("sk-ant-test-0000-not-a-real-key");

  const models = await qm("models");
  expect(models.code).toBe(1);
  expect(models.stderr).toContain("qm login copilot");
  expect(fake.hits("/models")).toHaveLength(0);
});

test("logout when not logged in says so and succeeds", async () => {
  const result = await qm("logout", "copilot");
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Not logged in to Copilot");
});

test("a denied login fails clearly and stores nothing", async () => {
  fake.denyWith = "access_denied";
  const result = await qm("login", "copilot");

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("access_denied");
  expect(existsSync(join(box.home, "credentials.json"))).toBe(false);
  expectNoSecrets(result);
});

test("an account without Copilot fails at login and stores nothing", async () => {
  fake.hasCopilot = false;
  const result = await qm("login", "copilot");

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("403");
  expect(existsSync(join(box.home, "credentials.json"))).toBe(false);
  expectNoSecrets(result);
});

test("a login GitHub no longer accepts says to log in again", async () => {
  fake.tokenLifetimeSeconds = -60;
  await qm("login", "copilot");
  fake.githubToken = "gho_rotatedSoTheStoredOneIsRevoked";

  const result = await qm("models");

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("qm login copilot");
  expectNoSecrets(result);
});
