import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { checkMessages, checkMessagesInBody } from "../src/rebuild-check.ts";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";
import { failure } from "./fake-provider.ts";
import { screenshot } from "./chat-image-fixture.ts";
import { sandbox, serve, type Sandbox } from "./harness.ts";

/**
 * Copilot sessions: what differs from the Anthropic API is credentials that
 * expire, limits read from the model listing, and cost in credits. The core
 * scenarios against both wire formats are in providers.test.ts.
 */

// claude-sonnet-4.6 in prices/copilot.json: 300 input, 1,500 output, 30
// cached-read, 375 cache-write credits per million tokens; $0.01 a credit.
const SONNET = ["run", "--provider", "copilot", "--model", "claude-sonnet-4.6"];
// gpt-4.1 goes by chat completions and is not in the built-in table.
const GPT = ["run", "--provider", "copilot", "--model", "gpt-4.1"];

let fake: FakeCopilot;
let box: Sandbox;

beforeEach(() => {
  fake = startFakeCopilot();
  box = sandbox();
});

afterEach(async () => {
  fake.chat.release();
  await fake.stop();
  box.cleanup();
});

const login = () => box.run(["login", "copilot"], "", fake.env);
const run = (args: string[], stdin: string, env: Record<string, string> = {}) => box.run(args, stdin, { ...fake.env, ...env });
const events = (type: string) => box.records()[0]!.filter((e) => e.type === type) as any[];
const sessionId = () => basename(box.recordFiles()[0]!, ".jsonl");
const sha256 = (bytes: Uint8Array | string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const chatCalls = () => fake.hits("/chat/completions").concat(fake.hits("/v1/messages"));

/** Wait until the running session has written usage for the given number of turns. */
async function turnDone(turns = 1) {
  for (let i = 0; i < 500; i++) {
    const file = box.recordFiles()[0];
    if (file && (readFileSync(file, "utf8").match(/"type":"turn_usage"/g)?.length ?? 0) >= turns) return;
    await Bun.sleep(20);
  }
  throw new Error("the turn never finished");
}

function priceGpt() {
  mkdirSync(join(box.home, "prices"), { recursive: true });
  writeFileSync(
    join(box.home, "prices", "copilot.json"),
    JSON.stringify({ models: { "gpt-4.1": { input: 200, output: 800, cacheRead: 50, cacheWrite: 0 } } }),
  );
}

async function expectAllVerified() {
  expect(events("request")).toHaveLength(fake.chat.requests.length);
  for (const [i, received] of fake.chat.requests.entries()) {
    const result = await box.run(["request", sessionId(), String(i + 1)]);
    expect(result.stderr).toContain("Verified");
    expect(sha256(result.stdout)).toBe(sha256(received.bytes));
  }
}

function expectNoSecrets(...outputs: string[]) {
  const record = readFileSync(box.recordFiles()[0]!, "utf8");
  expect(fake.copilotTokens.length).toBeGreaterThan(0);
  for (const secret of [fake.githubToken, fake.deviceCode, ...fake.copilotTokens]) {
    expect(record).not.toContain(secret);
    for (const output of outputs) expect(output).not.toContain(secret);
  }
  expect(record).not.toContain("secretsignature");
}

test("a session refuses to start before logging in to Copilot, and says how", async () => {
  const result = await run(GPT, "hello\n");

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("qm login copilot");
  expect(box.recordFiles()).toHaveLength(0);
  expect(chatCalls()).toHaveLength(0);
});

for (const [thinking, efforts, expected, retry] of [
  ["high", ["low", "medium", "high", "xhigh", "max"], "high", true],
  ["xhigh", ["low", "high", "max"], "max"],
  ["minimal", ["high"], "high"],
  ["minimal", ["none"], undefined],
  ["high", [], undefined],
] as const) {
  test(`adaptive Claude maps ${thinking} to ${expected ?? "no effort"}${retry ? " including retries" : ""}`, async () => {
    const id = "claude-haiku-5.5";
    fake.models = [{ id, contextWindow: 200000, maxPrompt: 100000, maxOutput: 100000,
      endpoints: ["/v1/messages", "/chat/completions"], supports: { adaptive_thinking: true, reasoning_effort: [...efforts] } }];
    mkdirSync(box.home, { recursive: true });
    writeFileSync(join(box.home, "config.json"), JSON.stringify({ thinking }));
    await login();
    if (retry) fake.chat.script(failure({ status: 429, errorType: "rate_limit_error", errorMessage: "rate limit", retryAfter: "0" }));
    fake.chat.script({ chunks: ["Hello."] });
    expect((await run(["run", "--provider", "copilot", "--model", id], "hello\n")).code).toBe(0);
    expect(fake.chat.requests).toHaveLength(retry ? 2 : 1);
    for (const { json } of fake.chat.requests) {
      expect(json.thinking).toMatchObject({ type: "adaptive" });
      expect(json.output_config?.effort).toBe(expected);
    }
    expect(events("request").map(e => e.hash)).toEqual(fake.chat.requests.map(r => sha256(r.bytes)));
    await expectAllVerified();
  });
}

test("a new Copilot Responses model receives reasoning on the Responses wire", async () => {
  const id = "gpt-6-luna";
  fake.models = [{ id, contextWindow: 200000, maxPrompt: 100000, maxOutput: 100000,
    endpoints: ["/responses"], supports: { reasoning_effort: ["low", "high", "xhigh"] } }];
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ thinking: "xhigh" }));
  await login();
  fake.chat.script({ chunks: ["Hello."] });
  expect((await run(["run", "--provider", "copilot", "--model", id], "hello\n")).code).toBe(0);
  expect(fake.chat.requests[0]!.json.reasoning?.effort).toBe("xhigh");
  expect(fake.chat.requests[0]!.json.thinking).toBeUndefined();
  await expectAllVerified();
});

test("Copilot's advertised reasoning efforts reach a chat-completions model", async () => {
  fake.models = [{ id: "gemini-4-hydrogen", contextWindow: 1000000, maxPrompt: 983040, maxOutput: 65536,
    endpoints: ["/chat/completions"], supports: { reasoning_effort: ["low", "medium", "high", "xhigh"] } }];
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ thinking: "xhigh" }));
  await login();
  fake.chat.script({ chunks: ["Hello."] });
  const result = await run(["run", "--provider", "copilot", "--model", "gemini-4-hydrogen"], "hello\n");
  expect(result.code).toBe(0);
  expect(fake.chat.requests[0]!.json.reasoning_effort).toBe("xhigh");
});

test("a model Copilot does not offer this account is refused before the session starts", async () => {
  await login();
  const result = await run(["run", "--provider", "copilot", "--model", "claude-not-offered"], "hello\n");

  expect(result.code).toBe(1);
  expect(result.stderr).toContain("claude-not-offered");
  expect(result.stderr).toContain("qm models");
  expect(box.recordFiles()).toHaveLength(0);
});

test("each turn is costed in credits and in dollars from Copilot's table, labelled with provider and unit", async () => {
  await login();
  fake.chat.script(
    { chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } },
    { chunks: ["Two."], usage: { input: 2000, output: 120, cacheRead: 6000 } },
  );

  const result = await run(SONNET, "alpha\nbeta\n");

  expect(result.code).toBe(0);
  // (1000*300 + 200*1500 + 5100*30 + 300*375) / 1e6 = 0.8655 credits = $0.008655
  expect(result.stderr).toContain("turn 1 tokens: 1,000 input, 200 output, 5,100 cached-read, 300 cache-write\n");
  expect(result.stderr).toContain("turn 1 cost: 0.865500 (copilot, credits) = $0.008655 (copilot, USD)\n");
  expect(result.stderr).toContain("session cost: 0.865500 (copilot, credits) = $0.008655 (copilot, USD) over 1 turn\n");
  // (2000*300 + 120*1500 + 6000*30) / 1e6 = 0.96 credits
  expect(result.stderr).toContain("turn 2 cost: 0.960000 (copilot, credits) = $0.009600 (copilot, USD)\n");
  expect(result.stderr).toContain("session cost: 1.825500 (copilot, credits) = $0.018255 (copilot, USD) over 2 turns\n");

  const [first] = events("turn_usage");
  expect(first.provider).toBe("copilot");
  expect(first.price).toEqual({ unit: "credits", perTokens: 1_000_000, input: 300, output: 1500, cacheRead: 30, cacheWrite: 375, alsoIn: { USD: 0.01 } });
  expect(first.cost.provider).toBe("copilot");
  expect(first.cost.unit).toBe("credits");
  expect(first.cost.amount).toBeCloseTo(0.8655, 12);
  expect(first.cost.alsoIn).toHaveLength(1);
  expect(first.cost.alsoIn[0].unit).toBe("USD");
  expect(first.cost.alsoIn[0].amount).toBeCloseTo(0.008655, 12);
  await expectAllVerified();
});

test("a turn Copilot rejected shows no usage rather than a zero cost in credits, and is not a priced session anywhere", async () => {
  // As milestone one's real run saw it: a 400 whose message ends with a full stop.
  await login();
  fake.chat.script(failure({ status: 400, errorType: "invalid_request_error", errorMessage: "The requested model is not supported." }));

  const result = await run(SONNET, "hello\n");

  expect(result.stderr).toContain("400 invalid_request_error: The requested model is not supported. ");
  expect(result.stderr).not.toContain("..");
  expect(result.stderr).toContain("turn 1 cost: none (no response)\n");
  expect(result.stderr).toContain("session cost: no usage over 1 turn");
  expect(result.stderr).not.toContain("0.000000");
  const [usage] = events("turn_usage");
  expect([usage.requests, usage.cost]).toEqual([0, null]);

  const listing = await box.run(["sessions"]);
  expect(listing.stdout).toContain("no usage");
  expect(listing.stdout).not.toContain("0.000000");
  expect(listing.stdout).not.toContain("total:");
  const table = await box.run(["cost", sessionId()]);
  expect(table.stdout).toContain("none (no response)");
  expect(table.stdout).not.toContain("0.000000");
});

test("the context share is measured against the limit in Copilot's model listing, not the native model's", async () => {
  await login();
  fake.chat.script({ chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } });

  const result = await run(SONNET, "alpha\n");

  // Pi's own table gives this model 1,000,000 tokens; the fake listing says a prompt may carry 128,000.
  expect(result.stderr).toContain("context: 6,600 of 128,000 tokens (5.2%)\n");
  expect(events("turn_usage")[0].context).toEqual({ tokens: 6600, limit: 128_000 });
  expect(events("session_start")[0].contextLimit).toEqual({ tokens: 128_000, source: "Copilot model listing: max_prompt_tokens", tier: "default" });

  // A listing with no prompt limit falls back to the context window.
  fake.models = fake.models.map((m) => (m.id === "claude-sonnet-4.6" ? { ...m, maxPrompt: undefined } : m));
  fake.chat.script({ chunks: ["One."], usage: { input: 1000, output: 200 } });
  const second = await run(SONNET, "alpha\n");
  expect(second.stderr).toContain("context: 1,200 of 200,000 tokens (0.6%)\n");
});

test("a response with no cached-token count is marked, and no cache notice nags about it", async () => {
  await login();
  priceGpt();
  fake.chat.script(
    { chunks: ["One."], usage: { input: 1000, output: 200 }, noCachedCounts: true },
    { chunks: ["Two."], usage: { input: 2000, output: 100 }, noCachedCounts: true },
  );

  const result = await run(GPT, "alpha\nbeta\n");

  expect(result.code).toBe(0);
  expect(result.stderr).toContain("turn 2 tokens: 2,000 input, 100 output, 0 cached-read, 0 cache-write (cached tokens not reported, so any are counted as input)\n");
  // (2000*200 + 100*800) / 1e6 = 0.48 credits
  expect(result.stderr).toContain(
    "turn 2 cost: 0.480000 (copilot, credits, cached tokens not reported) = $0.004800 (copilot, USD, cached tokens not reported)\n",
  );
  expect(result.stderr).not.toContain("no cache benefit");
  expect(events("turn_usage").map((t) => t.cacheReported)).toEqual([false, false]);
  expect(events("warning")).toHaveLength(0);

  const table = await box.run(["cost", sessionId()]);
  expect(table.stdout.split("\n").find((l) => /^\s*total\s/.test(l))).toContain("cached tokens not reported");
});

test("a response that reports zero cached tokens still gets the no-cache notice", async () => {
  await login();
  fake.chat.script({ chunks: ["One."], usage: { input: 1000, output: 200 } }, { chunks: ["Two."], usage: { input: 2000, output: 100 } });

  const result = await run(GPT, "alpha\nbeta\n");

  expect(result.stderr).toContain("notice: turn 2 got no cache benefit (0 cached-read tokens).");
  expect(result.stderr).not.toContain("not reported");
  expect(events("turn_usage").every((t) => t.cacheReported === undefined)).toBe(true);
});

test("a Copilot token refused mid-session is renewed and the request sent again, recorded, not counted as a retry", async () => {
  await login();
  fake.chat.script({ chunks: ["First."] }, { chunks: ["After renewal."] });

  const child = box.spawn(GPT, fake.env);
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  child.stdin.write("first\n");
  child.stdin.flush();
  await turnDone();
  const before = fake.copilotTokens.length;
  // Copilot drops the token well before its stated expiry.
  fake.revokeTokens();
  child.stdin.write("second\n");
  child.stdin.end();
  expect(await child.exited).toBe(0);
  const [out, err] = await Promise.all([stdout, stderr]);

  expect(out).toContain("After renewal.");
  expect(err).toContain("renewed it and sending again");
  expect(err).not.toContain("the provider request failed");
  expect(fake.copilotTokens.length).toBe(before + 1);
  // The resend carried the new token.
  const calls = fake.hits("/chat/completions");
  expect(calls.at(-1)!.headers.authorization).toBe(`Bearer ${fake.copilotTokens.at(-1)}`);
  expect(calls.at(-2)!.headers.authorization).not.toBe(calls.at(-1)!.headers.authorization);

  expect(events("request_failed").map((e) => [e.request, e.status, e.retryable])).toEqual([[2, 401, false]]);
  expect(events("request_retry").map((e) => [e.request, e.retry, e.waitFrom, e.waitMs])).toEqual([[2, null, "renewed-token", 0]]);
  // Three requests went out: the first turn's, the refused one, and the resend; the fake answered two.
  expect(events("request").map((e) => e.index)).toEqual([1, 2, 3]);
  for (const index of [1, 2, 3]) {
    const reprinted = await box.run(["request", sessionId(), String(index)]);
    expect(reprinted.stderr).toContain("Verified");
  }
  expectNoSecrets(out, err);
});

test("a token that renewal cannot replace ends the turn with advice to log in again", async () => {
  await login();
  fake.chat.script({ chunks: ["First."] }, { chunks: ["Never."] });

  const child = box.spawn(GPT, fake.env);
  const stderr = new Response(child.stderr).text();
  child.stdin.write("first\n");
  child.stdin.flush();
  await turnDone();
  fake.revokeTokens();
  // And GitHub no longer accepts the stored login either.
  fake.githubToken = "gho_rotatedSoTheStoredOneIsRevoked";
  child.stdin.write("second\n");
  child.stdin.end();
  expect(await child.exited).toBe(0);
  const err = await stderr;

  expect(err).toContain("401");
  expect(err).toContain("qm login");
  expect(err).toContain("not retried");
  expect(events("request_retry")).toHaveLength(0);
  expect(fake.chat.requests).toHaveLength(1);
});

test("a token near its expiry is renewed before the request, not after a refusal", async () => {
  // Tokens that live less than the five-minute margin are renewed before every use.
  fake.tokenLifetimeSeconds = 120;
  await login();
  fake.chat.script({ chunks: ["One."] }, { chunks: ["Two."] });

  const result = await run(GPT, "alpha\nbeta\n");

  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Two.");
  expect(events("request_failed")).toHaveLength(0);
  const sent = fake.hits("/chat/completions").map((r) => r.headers.authorization);
  expect(sent).toHaveLength(2);
  expect(new Set(sent).size).toBe(2);
  for (const value of sent) expect(fake.copilotTokens.map((t) => `Bearer ${t}`)).toContain(value!);
  expectNoSecrets(result.stdout, result.stderr);
});

test("a turn over the credits threshold is warned about", async () => {
  await login();
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ warnings: { turnCost: { credits: 0.5 } } }));
  fake.chat.script({ chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } });

  const result = await run(SONNET, "alpha\n");

  expect(result.stderr).toContain(
    "warning: turn 1 cost 0.865500 (copilot, credits) = $0.008655 (copilot, USD), over the per-turn threshold of 0.5 credits",
  );
});

test("a dollar threshold applies to a Copilot turn's dollar figure", async () => {
  await login();
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ warnings: { turnCost: { USD: 0.005 } } }));
  fake.chat.script({ chunks: ["One."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } });

  const result = await run(SONNET, "alpha\n");

  expect(result.stderr).toContain("over the per-turn threshold of $0.005");
});

// ------------------------------------------------- wire from the listing

/** Run one turn on `model` and return the path the chat request went to, and the recorded wire. */
async function wireFor(model: string, endpoints?: string[]) {
  fake.models.push({ id: model, contextWindow: 200000, maxPrompt: 128000, maxOutput: 16000, ...(endpoints ? { endpoints } : {}) });
  await login();
  fake.chat.script({ chunks: ["Hello."] });
  const result = await run(["run", "--provider", "copilot", "--model", model], "hi\n");
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("Hello.");
  const paths = fake.requests.filter((r) => r.method === "POST" && ["/chat/completions", "/v1/messages", "/responses"].includes(r.path)).map((r) => r.path);
  return { paths, wire: events("session_start")[0].wire };
}

test("a model that lists only /responses (and a WebSocket form) is sent by the responses wire, over plain HTTP", async () => {
  // gpt-6-luna is not in Pi's table; before, it went by chat completions and was refused.
  expect(await wireFor("gpt-6-luna", ["/responses", "ws:/responses"])).toEqual({ paths: ["/responses"], wire: "openai-responses" });
});

test("a model listing Anthropic messages goes by messages, whichever order the listing gives", async () => {
  expect(await wireFor("claude-haiku-9", ["/chat/completions", "/v1/messages"])).toEqual({ paths: ["/v1/messages"], wire: "anthropic-messages" });
});

test("a model listing completions and responses goes by completions", async () => {
  expect(await wireFor("hawk-goshawk", ["/chat/completions", "/responses"])).toEqual({ paths: ["/chat/completions"], wire: "openai-completions" });
});

test("the listing overrides Pi's table: a model Pi sends by responses that lists only completions goes by completions", async () => {
  fake.models = fake.models.filter((m) => m.id !== "gpt-5");
  expect(await wireFor("gpt-5", ["/chat/completions"])).toEqual({ paths: ["/chat/completions"], wire: "openai-completions" });
});

test("a model whose entry names no endpoints keeps Pi's choice", async () => {
  expect(await wireFor("gpt-4.1")).toEqual({ paths: ["/chat/completions"], wire: "openai-completions" });
});

for (const { model, vision, acceptsImages } of [
  { model: "mai-code-2", vision: true, acceptsImages: true },
  { model: "mai-code-2-flash", vision: true, acceptsImages: true },
  { model: "mai-code-2", vision: false, acceptsImages: false },
  { model: "mai-code-2-flash", vision: false, acceptsImages: false },
  { model: "unlisted-in-pi", vision: true, acceptsImages: true },
  { model: "unlisted-in-pi", vision: "true", acceptsImages: false },
  { model: "gpt-4.1", vision: "false", acceptsImages: true },
  { model: "gpt-4.1", vision: false, acceptsImages: false },
  { model: "gpt-4.1", vision: undefined, acceptsImages: true },
  { model: "unlisted-in-pi", vision: undefined, acceptsImages: false },
]) {
  test(`Copilot image input follows the model listing for ${model} (vision ${vision})`, async () => {
    fake.models = [{ id: model, vision, endpoints: ["/chat/completions"] }];
    expect((await login()).code).toBe(0);
    fake.chat.script({ chunks: ["Image received."] });
    const core = await serve(box, fake.env);
    try {
      const post = (url: string, body: unknown) => core.api(url, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const started = await post("/api/sessions", { provider: "copilot", model, cwd: box.work, permissionLevel: "ask" });
      expect(started.status, await started.clone().text()).toBe(201);
      const { id } = await started.json() as { id: string };
      const data = screenshot.toString("base64");
      const response = await post(`/api/sessions/${id}/messages`, { text: "What is in this image?", image: { type: "image", mimeType: "image/png", data } });
      expect(response.status).toBe(acceptsImages ? 202 : 400);
      if (!acceptsImages) {
        expect(await response.text()).toContain("does not support image attachments");
        expect(fake.chat.requests).toHaveLength(0);
        return;
      }
      await turnDone();
      expect(fake.chat.requests[0]?.headers["copilot-vision-request"]).toBe("true");
      expect(fake.chat.requests[0]?.json.messages.at(-1).content).toContainEqual({ type: "image_url", image_url: { url: `data:image/png;base64,${data}` } });
    } finally {
      await core.stop();
    }
  }, 30_000);
}

test("Copilot's Chat Completions screenshot message rebuilds from its recorded tool result", async () => {
  const model = "unlisted-screenshot-model";
  fake.models = [{ id: model, vision: true, endpoints: ["/chat/completions"] }];
  expect((await login()).code).toBe(0);
  const page = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: () => new Response("<h1>Ready</h1>", { headers: { "content-type": "text/html" } }),
  });
  try {
    mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
    writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ browser: { origins: [page.url.origin] } }));
    fake.chat.script(
      { chunks: [], toolUse: { id: "call_open", name: "browser", input: { action: "open", url: page.url.href } } },
      { chunks: [], toolUse: { id: "call_capture", name: "browser", input: { action: "screenshot" } } },
      { chunks: ["Captured."] },
    );
    const ran = await run(["run", "--provider", "copilot", "--model", model, "--permissions", "yolo"], "Capture the local page.\n");
    expect(ran.code, ran.stderr).toBe(0);
    expect(ran.stdout).toContain("Captured.");
    expect(fake.chat.requests).toHaveLength(3);
    const capture = events("tool_result").find(e => e.message.toolCallId === "call_capture")!;
    const image = capture.message.content.find((part: any) => part.type === "image");
    expect(image).toBeDefined();
    const received = fake.chat.requests[2]!;
    expect(received.headers["copilot-vision-request"]).toBe("true");
    expect(events("request")[2]!.acceptsImages).toBe(true);
    expect(received.json.messages.slice(-2)).toEqual([
      expect.objectContaining({ role: "tool", tool_call_id: "call_capture" }),
      { role: "user", content: [
        { type: "text", text: "Attached image(s) from tool result:" },
        { type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.data}` } },
      ] },
    ]);
    const reprinted = await box.run(["request", sessionId(), "3"]);
    expect(reprinted.stderr).toContain("Verified: request 3 of 3");
    expect(sha256(reprinted.stdout)).toBe(sha256(received.bytes));
    expect(reprinted.code, reprinted.stderr).toBe(0);
    expect(checkMessages(box.records()[0]!, 3)).toMatchObject({ ok: true, messages: expect.arrayContaining([
      { position: received.json.messages.length - 1, events: [capture.seq] },
    ]) });
  } finally {
    page.stop(true);
  }
}, 30_000);

test("Copilot continues an image conversation as text when the model listing disables vision", async () => {
  const listing = { id: "gpt-4.1", endpoints: ["/chat/completions"] };
  fake.models = [{ ...listing, vision: true }];
  expect((await login()).code).toBe(0);
  fake.chat.script({ chunks: ["Image received."] }, { chunks: ["Continued in text."] });
  const core = await serve(box, fake.env);
  try {
    const post = (url: string, body?: unknown) => core.api(url, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const started = await post("/api/sessions", { provider: "copilot", model: listing.id, cwd: box.work, permissionLevel: "ask" });
    expect(started.status, await started.clone().text()).toBe(201);
    const { id } = await started.json() as { id: string };
    const path = `/api/sessions/${id}`;
    const image = { type: "image", mimeType: "image/png", data: screenshot.toString("base64") };
    expect((await post(`${path}/messages`, { text: "Look at this", image })).status).toBe(202);
    await turnDone();
    expect((await post(`${path}/end`)).status).toBe(200);

    fake.models = [{ ...listing, vision: false }];
    const continued = await post(`${path}/continue`);
    expect(continued.status, await continued.clone().text()).toBe(201);
    expect(await continued.json()).toMatchObject({ id });
    expect((await post(`${path}/messages`, { text: "Another screenshot", image })).status).toBe(400);
    const placeholder = "(image omitted: model does not support images)";
    // The same text typed by the user must not be dropped or mistaken for Pi's placeholder.
    expect((await post(`${path}/messages`, { text: placeholder })).status).toBe(202);
    await turnDone(2);
    expect((await post(`${path}/end`)).status).toBe(200);

    expect(fake.chat.requests).toHaveLength(2);
    const [first, second] = fake.chat.requests;
    expect(first!.headers["copilot-vision-request"]).toBe("true");
    const priorUser = second!.json.messages.find((m: any) => m.role === "user");
    expect(priorUser.content).toEqual([{ type: "text", text: "Look at this" }, { type: "text", text: placeholder }]);
    expect(second!.json.messages.at(-1).content).toEqual([{ type: "text", text: placeholder }]);
    await expectAllVerified();
    const record = box.records()[0]!;
    expect(checkMessages(record, 1)).toMatchObject({ ok: true });
    const checked = checkMessages(record, 2);
    if (!checked.ok) throw new Error(checked.reason);
    expect(checked.messages.filter(m => second!.json.messages[m.position].role === "user").map(m => m.events))
      .toEqual(events("user_message").map(e => [e.seq]));
    expect(second!.headers["copilot-vision-request"]).toBeUndefined();

    const seq = events("request")[1]!.seq;
    const withoutImage = record.map(e => e.type === "user_message" && e.seq === events("user_message")[0]!.seq
      ? { ...e, message: { role: "user", content: [{ type: "text", text: "Look at this" }] } } : e);
    expect(checkMessagesInBody(withoutImage, seq, second!.json)).toMatchObject({ ok: false });
  } finally {
    await core.stop();
  }
}, 30_000);
