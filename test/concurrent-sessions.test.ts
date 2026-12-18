import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { connect, type ProviderName } from "../src/gateway.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { noExtensions } from "../src/extensions.ts";
import { rebuildRequest, requestEvents } from "../src/requests.ts";
import { Session } from "../src/runner.ts";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";
import { eventually, sandbox, type Sandbox } from "./harness.ts";

/**
 * Two sessions in one process on the same provider (ticket 01). The command
 * line runs one session per process, so these drive the runner directly; the
 * provider's HTTP boundary is still the fake's. Each record must hold only
 * the requests, failures and usage of the session that made them.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

let box: Sandbox;
let fake: FakeProvider | undefined;
let copilot: FakeCopilot | undefined;
const savedEnv = { ...process.env };

beforeEach(() => {
  box = sandbox();
  process.env.QM_HOME = box.home;
  // Retries without waiting.
  process.env.QM_RETRY_BASE_MS = "0";
});

afterEach(async () => {
  copilot?.chat.release();
  await fake?.stop();
  await copilot?.stop();
  fake = copilot = undefined;
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  box.cleanup();
});

async function session(provider: ProviderName, model: string): Promise<Session> {
  return new Session({ connection: await connect(provider, model), cwd: box.work, onEvent: () => {}, extensions: noExtensions(newSessionId()) });
}

const events = (s: Session): SessionEvent[] => readEvents(join(box.home, "sessions", `${s.record.sessionId}.jsonl`));
const ofType = (s: Session, type: string) => events(s).filter((e) => e.type === type) as any[];

/** Every request of the record, rebuilt and verified against its hash, as text. */
function sentTexts(s: Session): string[] {
  const all = events(s);
  return requestEvents(all).map((request) => {
    const rebuilt = rebuildRequest(all, request.index as number);
    if (!rebuilt.ok) throw new Error(`request ${request.index} does not verify: ${rebuilt.reason}`);
    return new TextDecoder().decode(rebuilt.bytes);
  });
}

test("two sessions on one provider with overlapping turns each record only their own requests and retries", async () => {
  fake = startFakeProvider();
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  await box.run(["login", "anthropic"], KEY + "\n");

  const alpha = await session("anthropic", "claude-sonnet-4-5");
  const bravo = await session("anthropic", "claude-sonnet-4-5");

  // Alpha's reply is held open while bravo's whole turn runs, a failed attempt and its retry included.
  fake.script({ chunks: ["Alpha ", "reply."], holdLast: true });
  const alphaTurn = alpha.turn("alpha question");
  await eventually("the first request", () => fake!.requests.length === 1, { timeout: 5_000, state: () => fake!.requests.length });
  fake.script(failure({ status: 500 }), { chunks: ["Bravo reply."] });
  expect(await bravo.turn("bravo question")).toBe(true);
  fake.release();
  expect(await alphaTurn).toBe(true);

  // A second turn each, started together.
  fake.script({ chunks: ["Again."] }, { chunks: ["Again."] });
  await Promise.all([alpha.turn("alpha again"), bravo.turn("bravo again")]);
  alpha.end("user_exit");
  bravo.end("user_exit");

  const alphaSent = sentTexts(alpha);
  const bravoSent = sentTexts(bravo);
  expect(alphaSent).toHaveLength(2);
  expect(bravoSent).toHaveLength(3);
  expect(alphaSent.length + bravoSent.length).toBe(fake.requests.length);
  for (const text of alphaSent) {
    expect(text).toContain("alpha question");
    expect(text).not.toContain("bravo");
  }
  for (const text of bravoSent) {
    expect(text).toContain("bravo question");
    expect(text).not.toContain("alpha");
  }

  expect(ofType(alpha, "request_failed")).toEqual([]);
  expect(ofType(alpha, "request_retry")).toEqual([]);
  expect(ofType(bravo, "request_failed").map((e) => [e.request, e.status])).toEqual([[1, 500]]);
  expect(ofType(bravo, "request_retry").map((e) => [e.request, e.retry])).toEqual([[1, 1]]);
});

test("response usage and a credential renewal are reported to the session that made the request, and requests outside a turn to none", async () => {
  copilot = startFakeCopilot();
  Object.assign(process.env, copilot.env);
  expect((await box.run(["login", "copilot"], "", copilot.env)).code).toBe(0);

  // gpt-4.1 goes by chat completions, where a response may leave out the cached-token count.
  const alpha = await session("copilot", "gpt-4.1");
  const bravo = await session("copilot", "gpt-4.1");

  // A request to the provider outside any turn, while both sessions are open.
  await fetch(`${copilot.url}/models`).then((r) => r.body?.cancel());

  // Alpha's response says nothing about cached tokens; bravo's does. Alpha's is held open across bravo's turn.
  copilot.chat.script({ chunks: ["Alpha ", "reply."], holdLast: true, noCachedCounts: true });
  const alphaTurn = alpha.turn("alpha question");
  await eventually("the first request", () => copilot!.chat.requests.length === 1, { timeout: 5_000, state: () => copilot!.chat.requests.length });
  copilot.chat.script({ chunks: ["Bravo reply."] });
  expect(await bravo.turn("bravo question")).toBe(true);
  copilot.chat.release();
  expect(await alphaTurn).toBe(true);

  expect(ofType(alpha, "turn_usage").map((e) => e.cacheReported)).toEqual([false]);
  expect(ofType(bravo, "turn_usage").map((e) => e.cacheReported)).toEqual([undefined]);

  // Copilot drops its token; alpha's next request is refused and alpha renews it. Bravo then uses the new token.
  copilot.revokeTokens();
  copilot.chat.script({ chunks: ["Alpha again."] }, { chunks: ["Bravo again."] });
  expect(await alpha.turn("alpha again")).toBe(true);
  expect(await bravo.turn("bravo again")).toBe(true);

  expect(ofType(alpha, "request_failed").map((e) => [e.request, e.status])).toEqual([[2, 401]]);
  expect(ofType(alpha, "request_retry").map((e) => [e.request, e.waitFrom])).toEqual([[2, "renewed-token"]]);
  expect(ofType(bravo, "request_failed")).toEqual([]);
  expect(ofType(bravo, "request_retry")).toEqual([]);

  // Only the turns' chat requests were recorded: alpha's two and its resend, bravo's two.
  expect(sentTexts(alpha)).toHaveLength(3);
  expect(sentTexts(bravo)).toHaveLength(2);
  for (const s of [alpha, bravo]) expect(ofType(s, "request").every((e) => !String(e.url).endsWith("/models"))).toBe(true);
});
