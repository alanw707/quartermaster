/**
 * Switching model mid-session (ADR-0018), in-process: the next request goes to
 * the new model (on another provider and wire, too), the record holds
 * `model_changed`, every request still rebuilds from the record, and a
 * continued session carries on with the model it ended on. Also the context
 * windows a model offers, from its own data only.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { codexWindows, connect, contextWindows, copilotWindows, anthropicWindows } from "../src/gateway.ts";
import { Session, SwitchRefused, TurnRunningError } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents } from "../src/record.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { continueSession } from "../src/continue.ts";
import { exchange } from "../src/exchange.ts";
import { modelInEffect } from "../src/model-switch.ts";
import { sessionList } from "../src/sessions.ts";
import { cliText } from "../src/cli-output.ts";
import { formatCost } from "../src/cost.ts";
import { startFakeProvider, ANTHROPIC_PATH, CHAT_COMPLETIONS_PATH, type FakeProvider } from "./fake-provider.ts";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";

let anthropic: FakeProvider;
let copilot: FakeCopilot;
let root: string;
const ENV = ["QM_HOME", "QM_ANTHROPIC_BASE_URL", "QM_GITHUB_BASE_URL", "QM_GITHUB_API_BASE_URL", "QM_COPILOT_BASE_URL"] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

beforeEach(() => {
  anthropic = startFakeProvider();
  copilot = startFakeCopilot();
  root = mkdtempSync(join(tmpdir(), "qm-switch-"));
  process.env.QM_HOME = join(root, "home");
  process.env.QM_ANTHROPIC_BASE_URL = anthropic.url;
  Object.assign(process.env, copilot.env);
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
  // A lapsed Copilot token: the first request renews it from the fake, as a real login would.
  setCredential("copilot", { kind: "copilot", githubToken: copilot.githubToken, copilotToken: "lapsed", copilotTokenExpiresAt: 0, apiBaseUrl: copilot.url });
});

afterEach(async () => {
  anthropic.release();
  await anthropic.stop();
  await copilot.stop();
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  rmSync(root, { recursive: true, force: true });
});

async function session() {
  const events: RunnerEvent[] = [];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: root,
    onEvent: (event) => events.push(event),
    readAnswer: async () => "y",
    extensions: noExtensions(newSessionId()),
  });
  return { s, events };
}

test("a switch to another provider's model sends the next request there, on its wire, and the record explains every request", async () => {
  anthropic.script(
    { thinking: ["Look at notes."], chunks: ["Reading."], toolUse: { id: "toolu_1", name: "read", input: { path: "notes.txt" } } },
    { chunks: ["It says hi."] },
  );
  await Bun.write(join(root, "notes.txt"), "hi\n");
  const { s, events } = await session();
  expect(await s.turn("read the notes")).toBe(true);

  const switched = s.switchModel(await connect("copilot", "gpt-4.1"));
  // gpt-4.1 cannot reason: Pi sends it no thinking, and the level says so.
  expect(switched).toMatchObject({ provider: "copilot", model: "gpt-4.1", wire: "openai-completions", thinking: "off", thinkingLevels: ["off"] });
  expect(events.at(-1)).toMatchObject({ type: "model_changed", provider: "copilot", model: "gpt-4.1", wire: "openai-completions", thinking: "off" });

  copilot.chat.script({ chunks: ["Copilot here."], usage: { input: 900, output: 5, cacheRead: 0 } });
  expect(await s.turn("and now?")).toBe(true);

  // The next request went to Copilot's chat completions, with the whole conversation so far.
  expect(anthropic.requests).toHaveLength(2);
  const sent = copilot.chat.requests;
  expect(sent).toHaveLength(1);
  expect(sent[0]!.path).toBe(CHAT_COMPLETIONS_PATH);
  expect(sent[0]!.json.model).toBe("gpt-4.1");
  const roles = sent[0]!.json.messages.map((m: any) => m.role);
  expect(roles).toEqual(["system", "user", "assistant", "tool", "assistant", "user"]);
  // The Anthropic thinking, signed for another model, goes as plain text (Pi's transform-messages).
  expect(JSON.stringify(sent[0]!.json.messages[2])).toContain("Look at notes.");

  const usage = events.filter((e) => e.type === "turn_usage") as Extract<RunnerEvent, { type: "turn_usage" }>[];
  expect(usage.map((u) => [u.usage.provider, u.usage.model])).toEqual([
    ["anthropic", "claude-sonnet-4-5"],
    ["copilot", "gpt-4.1"],
  ]);
  const anthropicCost = formatCost(usage[0]!.usage.cost!);
  // Copilot's gpt-4.1 is its included model, priced at nothing: kept apart from the Anthropic cost, never added to it.
  expect(cliText(usage[1]!).err).toContain(`session cost: ${anthropicCost} + [0.000000 (copilot, credits) = $0.000000 (copilot, USD)] over 2 turns\n`);
  // The cache starts over on a switch: no warning about it.
  expect(events.some((e) => e.type === "warning" && e.warning.kind === "no_cache")).toBe(false);

  s.end("user_exit");
  const record = readEvents(s.record.path);
  const change = record.find((e) => e.type === "model_changed")!;
  expect(change).toMatchObject({ provider: "copilot", model: "gpt-4.1", wire: "openai-completions", thinking: "off", contextLimit: { tokens: 64000 } });
  // Before the request it applies to.
  const firstCopilot = record.find((e) => e.type === "request" && String(e.url).startsWith(copilot.url))!;
  expect(change.seq).toBeLessThan(firstCopilot.seq);
  expect(checkRecord(record)).toEqual([]);
  expect(exchange(record).find((item) => item.kind === "model_changed")).toMatchObject({ text: "Switched to gpt-4.1 (Copilot), thinking off, 64k context" });
  expect(modelInEffect(record)).toMatchObject({ provider: "copilot", model: "gpt-4.1", wire: "openai-completions" });
  // The session list names the model it runs on now.
  expect(sessionList().sessions[0]).toMatchObject({ provider: "copilot", model: "gpt-4.1", costText: `${anthropicCost} + [0.000000 (copilot, credits) = $0.000000 (copilot, USD)]` });

  // Continued, it runs on the model it ended on.
  const continued = await continueSession(s.record.sessionId, { onEvent: () => {} });
  expect(Object.hasOwn((continued as any).options, "continuing")).toBe(false);
  expect(Object.hasOwn((continued as any).memory, "options")).toBe(false);
  expect(continued.runsOn).toMatchObject({ provider: "copilot", model: "gpt-4.1" });
  copilot.chat.script({ chunks: ["Still Copilot."] });
  expect(await continued.turn("one more")).toBe(true);
  expect(copilot.chat.requests).toHaveLength(2);
  expect(anthropic.requests).toHaveLength(2);
  continued.end("user_exit");
  expect(checkRecord(readEvents(s.record.path))).toEqual([]);
}, 30_000);

test.each([true, false])("Copilot Sonnet 5.5 suggestions use between-tools thinking without a retry (adaptive: %p)", async adaptive => {
  const { askSuggestion, suggestionIn } = await import("../src/suggest.ts");
  const id = "claude-sonnet-5.5";
  copilot.models.push({ id, contextWindow: 328000, maxPrompt: 200000, maxOutput: 128000,
    endpoints: ["/v1/messages"], supports: { adaptive_thinking: adaptive, reasoning_effort: ["low", "medium", "high"] } });
  copilot.chat.script({ chunks: ["Run the tests"] });
  const reply = await askSuggestion(await connect("copilot", id), "Suggest a next step", new AbortController().signal);
  expect(copilot.chat.requests).toHaveLength(1);
  expect(copilot.chat.requests[0]!.json.thinking).toEqual({ type: "between_tools" });
  expect(suggestionIn(reply)).toBe("Run the tests");
});

test("a Copilot long-context switch sends the catalog tier header through Pi", async () => {
  const { s } = await session();
  copilot.models.push({ id: "claude-sonnet-5.5", contextWindow: 328_000, maxPrompt: 200_000, maxOutput: 128_000, endpoints: ["/v1/messages"] });
  s.switchModel(await connect("copilot", "claude-sonnet-5.5"), { contextTokens: 936_000 });
  copilot.chat.script({ chunks: ["Long context."], usage: { input: 1000, output: 10 } });
  expect(await s.turn("hello")).toBe(true);
  const headers = copilot.chat.requests[0]!.headers;
  expect(headers["x-copilot-client-exp-assignment-context"] ?? headers["X-Copilot-Client-Exp-Assignment-Context"]).toBe("long_context");
  expect(readEvents(s.record.path).find((e) => e.type === "model_changed")).toMatchObject({ contextLimit: { tokens: 936_000, tier: "long_context" } });
  s.end("user_exit");
});

test("a switch on the same provider changes the model and the thinking level, and back again", async () => {
  anthropic.script({ chunks: ["One."] }, { chunks: ["Two."] }, { chunks: ["Three."] });
  const { s } = await session();
  await s.turn("one");
  s.switchModel(await connect("anthropic", "claude-haiku-4-5"), { thinking: "high" });
  await s.turn("two");
  s.switchModel(await connect("anthropic", "claude-sonnet-4-5"), { thinking: "off" });
  await s.turn("three");
  s.end("user_exit");

  expect(anthropic.requests.map((r) => r.path)).toEqual([ANTHROPIC_PATH, ANTHROPIC_PATH, ANTHROPIC_PATH]);
  expect(anthropic.requests.map((r) => r.json.model)).toEqual(["claude-sonnet-4-5", "claude-haiku-4-5", "claude-sonnet-4-5"]);
  expect(anthropic.requests[1]!.json.thinking?.type).toBe("enabled");
  expect(anthropic.requests[2]!.json.thinking).toEqual({ type: "disabled" });
  expect(checkRecord(readEvents(s.record.path))).toEqual([]);
});

test("a switch is refused while a turn runs, and for a thinking level or context window the model does not offer; nothing is recorded", async () => {
  anthropic.script({ chunks: ["Wait", "ing."], holdLast: true });
  const { s } = await session();
  const haiku = await connect("anthropic", "claude-3-5-haiku-20241022");
  const running = s.turn("go");
  for (let i = 0; i < 100 && !anthropic.requests.length; i++) await Bun.sleep(10);
  expect(() => s.switchModel(haiku)).toThrow(TurnRunningError);
  anthropic.release();
  await running;

  // Claude 3.5 Haiku cannot reason.
  expect(() => s.switchModel(haiku, { thinking: "high" })).toThrow(SwitchRefused);
  expect(() => s.switchModel(haiku, { contextTokens: 12_345 })).toThrow(SwitchRefused);
  s.end("user_exit");
  expect(readEvents(s.record.path).some((e) => e.type === "model_changed")).toBe(false);
});

test("the context windows offered come from the model's own data, never past what the provider enforces", () => {
  // Distinct figures, smallest first, none past the cap; a figure given twice keeps its first source.
  expect(contextWindows(300, { tokens: 200, source: "a" }, undefined, { tokens: 400, source: "b" }, { tokens: 200, source: "c" }, { tokens: 100, source: "d" })).toEqual([
    { tokens: 100, source: "d" },
    { tokens: 200, source: "a" },
  ]);
  // Copilot offers the normal prompt limit and its catalog-wide long-context tier.
  expect(copilotWindows({ id: "claude-sonnet-5.5", maxPromptTokens: 128_000, contextWindow: 200_000 })).toEqual([
    { tokens: 128_000, source: "Copilot model listing: max_prompt_tokens", tier: "default" },
    { tokens: 936_000, source: "Copilot long_context tier", tier: "long_context" },
  ]);
  expect(copilotWindows({ id: "claude-sonnet-5.5", contextWindow: 200_000 })).toEqual([
    { tokens: 200_000, source: "Copilot model listing: max_context_window_tokens", tier: "default" },
    { tokens: 936_000, source: "Copilot long_context tier", tier: "long_context" },
  ]);
  expect(copilotWindows({ id: "mai-code-2", maxPromptTokens: 922_000, contextWindow: 1_050_000 })).toEqual([
    { tokens: 922_000, source: "Copilot model listing: max_prompt_tokens", tier: "default" },
  ]);
  expect(copilotWindows({})).toEqual([]);
  // Codex lists the window a model is offered with and the ceiling the backend enforces (ADR-0011).
  expect(codexWindows("gpt-5.5", { contextWindow: 272_000, maxContextWindow: 872_000 }).map((w) => w.tokens)).toEqual([272_000, 872_000]);
  expect(codexWindows("gpt-5.5", { contextWindow: 272_000, maxContextWindow: null }).map((w) => w.tokens)).toEqual([272_000]);
  // Not listed: Pi's table stands in; an id Pi does not know has none.
  expect(codexWindows("gpt-5.5", undefined)).toEqual([{ tokens: 272_000, source: "Pi's Codex model table" }]);
  expect(codexWindows("gpt-unknown", undefined)).toEqual([]);
  // The Anthropic API has no listing: Pi's table, 1M where Pi says so (and no beta header is needed for it).
  expect(anthropicWindows("claude-sonnet-4-6").map((w) => w.tokens)).toEqual([1_000_000]);
  expect(anthropicWindows("claude-sonnet-4-5").map((w) => w.tokens)).toEqual([200_000]);
  expect(anthropicWindows("claude-unknown")).toEqual([]);
});

test("a Copilot model's own listing decides images and reasoning, over Pi's table", async () => {
  const { copilotModel } = await import("../src/gateway.ts");
  const { thinkingLevelsOf } = await import("../src/gateway.ts");
  // Unknown to Pi, but the listing says it sees images and reasons.
  const fresh = copilotModel("not-in-pi-table", "http://x", { id: "not-in-pi-table", name: "n", endpoints: ["/chat/completions"], acceptsImages: true, reasoning: true });
  expect(fresh.input).toEqual(["text", "image"]);
  expect(thinkingLevelsOf(fresh).length).toBeGreaterThan(1);
  // A listing that says nothing leaves an unknown model text-only and non-reasoning.
  const silent = copilotModel("not-in-pi-table", "http://x", { id: "not-in-pi-table", name: "n", endpoints: ["/chat/completions"] });
  expect(silent.input).toEqual(["text"]);
  expect(thinkingLevelsOf(silent)).toEqual(["off"]);
  // A text-only listing beats Pi's table.
  const text = copilotModel("claude-sonnet-4.6", "http://x", { id: "claude-sonnet-4.6", name: "n", endpoints: ["/v1/messages"], acceptsImages: false });
  expect(text.input).toEqual(["text"]);
});
