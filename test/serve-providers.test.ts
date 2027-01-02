import { afterEach, beforeEach, expect, test } from "bun:test";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { anthropicOrder } from "../src/model-list.ts";

/**
 * Providers and their models through `qm serve`, for the new-session form:
 * the same sources as `qm models`, and the login command when there is no login.
 */

let fake: FakeCopilot;
let box: Sandbox;
let core: Served | undefined;

beforeEach(() => {
  fake = startFakeCopilot();
  box = sandbox();
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

test("the providers are listed, each with the command that logs in to it", async () => {
  core = await serve(box, fake.env);
  const { providers } = await core.json("/api/providers");
  expect(providers.map(({ name, login }: any) => ({ name, login }))).toEqual([
    { name: "anthropic", login: "qm login anthropic" },
    { name: "copilot", login: "qm login copilot" },
    { name: "codex", login: "qm login codex" },
    { name: "openrouter", login: "qm login openrouter" },
    { name: "opencode", login: "qm login opencode" },
    { name: "opencode-go", login: "qm login opencode-go" },
  ]);
});

test("Copilot's models come from its listing, with the context limit a session would use, as qm models lists them", async () => {
  fake.models.push({ id: "claude-sonnet-5.5", contextWindow: 328000, maxPrompt: 200000, maxOutput: 128000, endpoints: ["/v1/messages"] });
  await box.run(["login", "copilot"], "", fake.env);
  const printed = await box.run(["models", "copilot"], "", fake.env);
  core = await serve(box, fake.env);

  const body = await core.json("/api/providers/copilot/models");

  expect(body.provider).toBe("copilot");
  // Chat models only, in the listing's order.
  expect(body.models.map((m: any) => m.id)).toEqual(["claude-sonnet-4.5", "gpt-5", "gpt-4.1", "claude-sonnet-4.6", "claude-sonnet-5.5"]);
  expect(body.models[0]).toEqual({
    id: "claude-sonnet-4.5",
    name: "claude-sonnet-4.5",
    contextLimit: { tokens: 128000, source: "Copilot model listing: max_prompt_tokens", tier: "default" },
    contextWindows: [
      { tokens: 128000, source: "Copilot model listing: max_prompt_tokens", tier: "default" },
    ],
    thinkingLevels: ["off", "minimal", "low", "medium", "high"],
  });
  expect(body.models.find((model: any) => model.id === "claude-sonnet-5.5").contextWindows).toEqual([
    { tokens: 200000, source: "Copilot model listing: max_prompt_tokens", tier: "default" },
    { tokens: 936000, source: "Copilot long_context tier", tier: "long_context" },
  ]);
  for (const model of body.models) expect(printed.stdout).toContain(model.id);
});

test("a Copilot model the account's policy disables is not offered to start on; qm models still lists it, marked", async () => {
  fake.models.push({ id: "claude-opus-5", contextWindow: 264000, maxPrompt: 200000, maxOutput: 64000, policy: "disabled" });
  fake.models.push({ id: "claude-haiku-4.5", contextWindow: 200000, maxPrompt: 128000, maxOutput: 32000, policy: "enabled" });
  await box.run(["login", "copilot"], "", fake.env);
  const printed = await box.run(["models", "copilot"], "", fake.env);
  core = await serve(box, fake.env);

  const body = await core.json("/api/providers/copilot/models");

  const ids = body.models.map((m: any) => m.id);
  expect(ids).not.toContain("claude-opus-5");
  expect(ids).toContain("claude-haiku-4.5");
  expect(ids).toContain("gpt-4.1");
  expect(printed.stdout).toMatch(/claude-opus-5 .* disabled/);
});

test("a provider with no login answers with an error that names the login command", async () => {
  core = await serve(box, fake.env);

  for (const provider of ["copilot", "codex", "anthropic"]) {
    const response = await core.api(`/api/providers/${provider}/models`);
    expect(response.status).toBe(409);
    const body: any = await response.json();
    expect(body.login).toBe(`qm login ${provider}`);
    expect(body.error).toContain(`Run: qm login ${provider}`);
  }
});

test("the Anthropic API's models come from Pi's table, once there is a key", async () => {
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  core = await serve(box, fake.env);

  const body = await core.json("/api/providers/anthropic/models");

  const sonnet = body.models.find((m: any) => m.id === "claude-sonnet-4-5");
  expect(sonnet.contextLimit).toEqual({ tokens: 200000, source: "Pi's anthropic model table" });
});

test("an unknown provider has no models", async () => {
  core = await serve(box, fake.env);
  expect((await core.api("/api/providers/nobody/models")).status).toBe(404);
});

test("Anthropic's models start with the newest Sonnet, not the first by name", () => {
  const ids = ["claude-3-5-haiku-20241022", "claude-3-7-sonnet-20250219", "claude-haiku-4-5", "claude-opus-4-7", "claude-sonnet-4-20250514", "claude-sonnet-4-6", "claude-sonnet-4-5-20250929", "claude-sonnet-4-5", "claude-next"];
  expect(anthropicOrder(ids.map((id) => ({ id }))).map(({ id }) => id)).toEqual([
    "claude-sonnet-4-6", "claude-sonnet-4-5", "claude-sonnet-4-5-20250929", "claude-sonnet-4-20250514", "claude-3-7-sonnet-20250219",
    "claude-opus-4-7", "claude-haiku-4-5", "claude-3-5-haiku-20241022", "claude-next",
  ]);
});
