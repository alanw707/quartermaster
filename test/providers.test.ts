import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { loginToFakeCodex, startFakeCodex } from "./fake-codex.ts";
import { startFakeCopilot } from "./fake-copilot.ts";
import { failure, startFakeProvider, type ScriptedProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * The core scenarios, run against each provider and wire format: the Anthropic
 * API (Anthropic messages), Copilot with a model Pi reaches by chat
 * completions, Copilot with a Claude model Pi reaches by Anthropic
 * messages, and Codex through a ChatGPT sign-in (the responses format over
 * SSE, retried by Pi's own provider, not by qm). The scenarios are written once; nothing in them knows which
 * provider is in use beyond how to start it.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

type Chat = Omit<ScriptedProvider, "handle">;

type Variant = {
  name: string;
  /** Start the fake server(s) and log in; returns what a scenario needs. */
  start(box: Sandbox): Promise<{
    chat: Chat;
    env: Record<string, string>;
    /** Every credential handed out so far; none may reach the record or the output. */
    secrets(): string[];
    stop(): Promise<void>;
  }>;
  run: string[];
  /** The context limit the readout must use. */
  limit: string;
  /** The wire path chat requests go to. */
  path: string;
};

const VARIANTS: Variant[] = [
  {
    name: "anthropic (Anthropic messages)",
    async start(box) {
      const fake = startFakeProvider();
      await box.run(["login", "anthropic"], KEY + "\n");
      return { chat: fake, env: { QM_ANTHROPIC_BASE_URL: fake.url }, secrets: () => [KEY], stop: fake.stop };
    },
    run: ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "ask"],
    limit: "200,000",
    path: "/v1/messages",
  },
  ...[
    { model: "gpt-4.1", limit: "64,000", path: "/chat/completions", wire: "chat completions" },
    { model: "claude-sonnet-4.6", limit: "128,000", path: "/v1/messages", wire: "Anthropic messages" },
  ].map(({ model, limit, path, wire }) => ({
    name: `copilot ${model} (${wire})`,
    async start(box: Sandbox) {
      const fake = startFakeCopilot();
      await box.run(["login", "copilot"], "", fake.env);
      return {
        chat: fake.chat,
        env: fake.env,
        secrets: () => [fake.githubToken, fake.deviceCode, ...fake.copilotTokens],
        stop: fake.stop,
      };
    },
    run: ["run", "--provider", "copilot", "--model", model, "--permissions", "ask"],
    limit,
    path,
  })),
  {
    name: "codex gpt-5.4 (Codex responses over SSE)",
    async start(box) {
      const fake = startFakeCodex();
      const login = await loginToFakeCodex(box, fake);
      if (login.code !== 0) throw new Error(`codex login failed: ${login.stderr}`);
      return {
        chat: fake.chat,
        env: fake.env,
        secrets: () => [fake.accountId, ...fake.accessTokens, ...fake.refreshTokens, ...fake.codes],
        stop: async () => {
          // Every request went over plain HTTP: no WebSocket was ever opened.
          expect(fake.websocketUpgrades).toBe(0);
          await fake.stop();
        },
      };
    },
    run: ["run", "--provider", "codex", "--model", "gpt-5.4", "--permissions", "ask"],
    limit: "272,000",
    path: "/codex/responses",
  },
];

/** A responses-format tool call id is `<call id>|<item id>`; the others are the call id alone. */
const callId = (toolCallId: string) => toolCallId.split("|")[0];

const sha256 = (bytes: Uint8Array | string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");

/** The messages a request carried: `messages`, or `input` in the responses format. */
const history = (request: { json: any }): any[] => request.json.messages ?? request.json.input;

/** The tool results a request carried, whichever wire format it is in. */
function toolResultsIn(request: { json: any }): { id: string; text: string }[] {
  const results: { id: string; text: string }[] = [];
  for (const message of history(request)) {
    if (message.role === "tool") results.push({ id: message.tool_call_id, text: String(message.content) });
    if (message.type === "function_call_output") results.push({ id: message.call_id, text: String(message.output) });
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "tool_result") continue;
      const text = typeof block.content === "string" ? block.content : block.content.map((c: any) => c.text ?? "").join("");
      results.push({ id: block.tool_use_id, text });
    }
  }
  return results;
}

/** Reads a child's output stream as it arrives. */
function watch(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let done = false;
  const finished = (async () => {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    done = true;
  })();
  return {
    get text() {
      return text;
    },
    async until(wanted: string, timeoutMs = 15_000) {
      const start = Date.now();
      while (!text.includes(wanted)) {
        if (done) throw new Error(`stream ended without "${wanted}":\n${text}`);
        if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for "${wanted}":\n${text}`);
        await Bun.sleep(20);
      }
    },
    finished,
  };
}

for (const variant of VARIANTS) {
  describe(variant.name, () => {
    let box: Sandbox;
    let chat: Chat;
    let env: Record<string, string>;
    let secrets: () => string[];
    let stop: () => Promise<void>;
    let trigger: string;

    beforeEach(async () => {
      box = sandbox();
      ({ chat, env, secrets, stop } = await variant.start(box));
      trigger = join(box.home, "interrupt-now");
      env = { ...env, QM_TEST_INTERRUPT_FILE: trigger, QM_RETRY_BASE_MS: "1", QM_RETRY_MAX_WAIT_MS: "20" };
    });

    afterEach(async () => {
      chat.release();
      await stop();
      box.cleanup();
    });

    const events = (type: string) => box.records()[0]!.filter((e) => e.type === type) as any[];
    const sessionId = () => basename(box.recordFiles()[0]!, ".jsonl");

    /** Every request rebuilds from the record and matches the bytes the fake received; no credential is in the record or output. */
    async function expectFaithfulRecord(...outputs: string[]) {
      expect(chat.requests.length).toBeGreaterThan(0);
      for (const request of chat.requests) expect(request.path).toBe(variant.path);
      expect(events("request")).toHaveLength(chat.requests.length);
      for (const [i, received] of chat.requests.entries()) {
        const result = await box.run(["request", sessionId(), String(i + 1)], "", env);
        expect(result.code).toBe(0);
        expect(result.stderr).toContain("Verified");
        expect(sha256(result.stdout)).toBe(sha256(received.bytes));
      }
      const record = readFileSync(box.recordFiles()[0]!, "utf8");
      // The credential did go over the wire, so the check below is not vacuous.
      const sent = chat.requests[0]!.headers;
      expect(sent["authorization"] ?? sent["x-api-key"]).toBeTruthy();
      for (const secret of secrets()) {
        expect(record).not.toContain(secret);
        for (const output of outputs) expect(output).not.toContain(secret);
      }
      for (const value of [sent["authorization"], sent["x-api-key"]]) if (value) expect(record).not.toContain(value);
      expect(record).not.toContain("secretsignature");
    }

    test("a plain reply streams, is metered against the right limit, and is recorded faithfully", async () => {
      chat.script({ chunks: ["Hello ", "there."], usage: { input: 1000, output: 200, cacheRead: 300 } });

      const result = await box.run(variant.run, "hi\n", env);

      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Hello there.");
      expect(result.stderr).toContain("turn 1 tokens: 1,000 input, 200 output, 300 cached-read, 0 cache-write\n");
      expect(result.stderr).toContain(`context: 1,500 of ${variant.limit} tokens`);
      expect(result.stderr).not.toContain("not reported");
      await expectFaithfulRecord(result.stdout, result.stderr);
    });

    test("an approved tool call runs, and its result goes back to the model", async () => {
      chat.script(
        { chunks: [], toolUse: { id: "call_w1", name: "write", input: { path: "new.txt", content: "fresh\n" } } },
        { chunks: ["Written."] },
      );

      const result = await box.run(variant.run, "make the file\ny\n", env);

      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Allow?");
      expect(result.stdout).toContain("Written.");
      expect(readFileSync(join(box.work, "new.txt"), "utf8")).toBe("fresh\n");
      const [outcome] = toolResultsIn(chat.requests[1]!);
      expect(outcome!.id).toBe("call_w1");
      expect(outcome!.text).not.toContain("denied");
      expect(events("permission")[0]).toMatchObject({ decision: "allowed", by: "user" });
      expect(callId(events("permission")[0].toolCallId)).toBe("call_w1");
      await expectFaithfulRecord(result.stdout, result.stderr);
    });

    test("a denied tool call changes nothing and the model is told", async () => {
      writeFileSync(join(box.work, "keep.txt"), "original");
      chat.script(
        { chunks: [], toolUse: { id: "call_w1", name: "write", input: { path: "keep.txt", content: "overwritten" } } },
        { chunks: ["Another way, then."] },
      );

      const result = await box.run(variant.run, "overwrite it\nn\n", env);

      expect(result.code).toBe(0);
      expect(readFileSync(join(box.work, "keep.txt"), "utf8")).toBe("original");
      expect(result.stdout).toContain("Another way, then.");
      const [outcome] = toolResultsIn(chat.requests[1]!);
      expect(outcome!.id).toBe("call_w1");
      expect(outcome!.text).toContain("denied by user");
      expect(events("permission")[0]).toMatchObject({ decision: "denied", by: "user" });
      expect(callId(events("permission")[0].toolCallId)).toBe("call_w1");
      await expectFaithfulRecord(result.stdout, result.stderr);
    });

    test("a server error is retried, recorded, and the reply arrives", async () => {
      chat.script(failure({ status: 500, errorType: "api_error", errorMessage: "Internal server error" }), { chunks: ["Back."] });

      const result = await box.run(variant.run, "hello\n", env);

      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Back.");
      expect(result.stderr).toContain("request 1 failed: 500");
      expect(result.stderr).toContain("Internal server error");
      expect(result.stderr).toContain("retry 1 of 3");
      expect(events("request_failed").map((e) => [e.request, e.status, e.retryable])).toEqual([[1, 500, true]]);
      expect(events("request_retry").map((e) => [e.request, e.retry, e.waitFrom])).toEqual([[1, 1, "backoff"]]);
      await expectFaithfulRecord(result.stdout, result.stderr);
    });

    test("an interrupted turn is recorded with its partial reply, and the next turn goes on", async () => {
      chat.script({ chunks: ["Partial ", "never sent."], holdLast: true }, { chunks: ["Second reply."] });

      const child = box.spawn(variant.run, env);
      const out = watch(child.stdout);
      const err = watch(child.stderr);
      child.stdin.write("first question\n");
      child.stdin.flush();
      await out.until("Partial");

      writeFileSync(trigger, "");
      while (existsSync(trigger)) await Bun.sleep(10);
      await err.until("interrupted");
      child.stdin.write("second question\n");
      child.stdin.end();
      expect(await child.exited).toBe(0);
      await Promise.all([out.finished, err.finished]);

      expect(out.text).toContain("Second reply.");
      expect(out.text).not.toContain("never sent.");
      expect(events("interrupt")[0]).toMatchObject({ turn: 1, during: "reply" });
      const partial = events("assistant_message")[0];
      expect(partial.message.stopReason).toBe("aborted");
      expect(partial.message.content[0].text).toBe("Partial ");
      expect(JSON.stringify(history(chat.requests[1]!))).toContain("second question");
      await expectFaithfulRecord(out.text, err.text);
    });

    test("a reply with no usage is counted locally and marked as such", async () => {
      chat.script({ chunks: ["No figures."], usage: null });

      const result = await box.run(variant.run, "hello there\n", env);

      expect(result.code).toBe(0);
      expect(result.stdout).toContain("No figures.");
      expect(result.stderr).toMatch(/turn 1 tokens: .* \(counted locally\)\n/);
      expect(result.stderr).toMatch(/context: .* of [\d,]+ tokens \(.*counted locally\)/);
      expect(events("turn_usage")[0].countedLocally).toBe(true);
      await expectFaithfulRecord(result.stdout, result.stderr);
    });
  });
}
