import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeCodex, loginToFakeCodex, type FakeCodex } from "./fake-codex.ts";
import { startFakeProvider, failure, type FakeProvider, type Script } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox } from "./harness.ts";
import { allRequests, contextRequests, inspectRequest } from "../src/inspect.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import { canSearch, noteEvent, searchText, type SearchTrace } from "../src/web/search.ts";
import type { SessionEvent } from "../src/record.ts";

/** `web_search` (ADR-0031): the provider's own search, in a request of its own that is recorded, budgeted and paid for like any other. */
let box: Sandbox;
let fake: FakeProvider;
let codex: FakeCodex | undefined;

beforeEach(async () => {
  box = sandbox();
  fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
});
afterEach(async () => { await fake.stop(); await codex?.stop(); codex = undefined; box.cleanup(); });

const PAGES = [{ url: "https://bun.sh/blog/bun-v1.4?utm_source=openai", title: "Bun v1.4" }, { url: "https://bun.sh/docs", title: "Bun docs" }];
const call: Script = { chunks: ["Let me look."], toolUse: { name: "web_search", input: { query: "latest Bun version" } }, usage: { input: 1000, output: 10, cacheRead: 5000 } };
const found: Script = { chunks: ["Bun 1.4.5 is current."], webSearch: { queries: ["bun release"], pages: PAGES }, usage: { input: 4000, output: 40 } };
const last: Script = { chunks: ["It is 1.4.5."], usage: { input: 1100, output: 8, cacheRead: 6000 } };
const run = (stdin: string, level = "yolo", env: Record<string, string> = {}) =>
  box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", level], stdin, { QM_ANTHROPIC_BASE_URL: fake.url, ...env });
const record = () => box.records()[0]! as unknown as SessionEvent[];
const of = (type: string) => record().filter((e) => e.type === type) as any[];
const resultText = () => of("tool_result")[0].message.content[0].text as string;

test("on the Anthropic API a search is a request of its own: nothing of the conversation in it, its answer and sources the tool's result", async () => {
  fake.script(call, found, last);
  const result = await run("Which Bun is current? My secret plan is x.\n");
  expect(result.code).toBe(0);
  const [first, search, second] = fake.requests;
  expect(first!.json.tools.map((t: any) => t.name)).toContain("web_search");
  expect(search!.json.tools).toEqual([{ type: "web_search_20250305", name: "web_search", max_uses: 5 }]);
  expect(search!.json.messages).toHaveLength(1);
  expect(JSON.stringify(search!.json)).toContain("latest Bun version");
  expect(JSON.stringify(search!.json)).not.toContain("secret plan");
  expect(resultText()).toBe("Bun 1.4.5 is current.\n\nSources:\n- Bun v1.4: https://bun.sh/blog/bun-v1.4\n- Bun docs: https://bun.sh/docs");
  expect(JSON.stringify(second!.json.messages)).toContain("Bun 1.4.5 is current.");
});

test("the search is recorded whole, counted in the turn's tokens and cost, and is no part of the context", async () => {
  fake.script(call, found, last);
  await run("Which Bun is current?\n");
  expect(of("request").map((e) => [e.index, e.purpose])).toEqual([[1, undefined], [2, "web_search"], [3, undefined]]);
  expect(of("web_search")[0]).toMatchObject({ query: "latest Bun version", searches: 1, message: { usage: { input: 4000, output: 40 } } });
  const [usage] = of("turn_usage");
  expect(usage.requests).toBe(3);
  expect(usage.tokens).toEqual({ input: 6100, output: 58, cacheRead: 11000, cacheWrite: 0 });
  expect(usage.context.tokens).toBe(1100 + 6000 + 8);
  expect(checkRecord(record())).toEqual([]);

  const requests = allRequests(record());
  expect(requests[1]).toMatchObject({ purpose: "web_search", failed: false, stop: "stop", cacheMiss: false, tokens: { sent: 4000, output: 40 } });
  // The request after it is judged against the conversation's last one, not the search.
  expect(requests[2]!.cacheMiss).toBe(false);
  expect(contextRequests(record()).map((r) => r.index)).toEqual([1, 3]);
  expect(inspectRequest(record(), 2)).toMatchObject({ verified: true });
  expect(inspectRequest(record(), 3)).toMatchObject({ verified: true });
  expect(of("warning")).toEqual([]);
});

test("the app's Inspector and savings, read through the session index, show the search as one", async () => {
  fake.script(call, found, last);
  await run("Which Bun is current?\n");
  const core = await serve(box);
  try {
    const id = of("session_start")[0].sessionId;
    const { requests } = await core.json(`/api/sessions/${id}/requests`);
    expect(requests.map((r: any) => [r.index, r.purpose, r.stop])).toEqual([[1, undefined, "toolUse"], [2, "web_search", "stop"], [3, undefined, "stop"]]);
    expect(requests[1].tokens).toMatchObject({ sent: 4000, output: 40 });
    const savings = await core.json(`/api/sessions/${id}/savings`);
    expect(savings).toMatchObject({ requests: 2, usage: { requests: 2 } });
  } finally {
    await core.stop();
  }
});

test("on Codex the search goes through the ChatGPT sign-in, and marks its links as OpenAI's no longer", async () => {
  codex = startFakeCodex();
  await loginToFakeCodex(box, codex);
  codex.chat.script(call, found, last);
  const result = await box.run(["run", "--provider", "codex", "--model", "gpt-5.4", "--permissions", "yolo"], "Which Bun is current?\n", codex.env);
  expect(result.code).toBe(0);
  const search = codex.chat.requests[1]!;
  expect(search.json.tools).toEqual([{ type: "web_search", external_web_access: true }]);
  expect(JSON.stringify(search.json.input)).not.toContain("Which Bun is current?");
  expect(resultText()).toContain("- Bun v1.4: https://bun.sh/blog/bun-v1.4\n- Bun docs: https://bun.sh/docs");
  expect(of("web_search")[0].searches).toBe(1);
  expect(checkRecord(record())).toEqual([]);
});

test("a search is asked about, with the query in the prompt; denied, nothing is sent", async () => {
  fake.script(call, last);
  const result = await run("Which Bun is current?\nn\n", "ask");
  expect(result.stderr + result.stdout).toContain("Permission needed to search the web for:");
  expect(result.stderr + result.stdout).toContain("latest Bun version");
  expect(fake.requests).toHaveLength(2);
  expect(of("permission")[0]).toMatchObject({ name: "web_search", decision: "denied" });
  expect(of("web_search")).toEqual([]);
});

test("a search the provider refuses is a tool error the model can go on from, and an answer made without searching says so", async () => {
  fake.script(call, failure({ status: 400, errorType: "invalid_request_error", errorMessage: "web search is not enabled" }), last);
  expect((await run("Which Bun is current?\n")).code).toBe(0);
  expect(of("tool_result")[0].message.isError).toBe(true);
  expect(resultText()).toContain("web search is not enabled");
  expect(of("turn_usage")[0].requests).toBe(2);
  expect(of("assistant_message").at(-1).message.content[0].text).toBe("It is 1.4.5.");

  const nothing: SearchTrace = { searches: 0, cited: [], found: [] };
  expect(searchText("Probably 1.4.", nothing)).toContain("no web search for this answer");
});

test("a request budget counts the search, and one that is reached stops it before it is sent", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ budgets: { session: { amount: 1, unit: "requests" } } }));
  fake.script(call, found, last);
  await run("Which Bun is current?\n");
  expect(fake.requests).toHaveLength(1);
  expect(of("web_search")).toEqual([]);
  expect(resultText()).toContain("budget");
});

test("only Codex and the Anthropic API can search", () => {
  expect((["anthropic", "codex", "copilot"] as const).filter((provider) => canSearch({ provider }))).toEqual(["anthropic", "codex"]);
});

test("tools.web_search false leaves the tool out", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ tools: { web_search: false } }));
  fake.script({ chunks: ["Hello."] });
  await run("Hi\n");
  expect(fake.requests[0]!.json.tools.map((t: any) => t.name)).not.toContain("web_search");
});

test("only http and https pages are listed, each once, the cited ones before those merely found", () => {
  const trace: SearchTrace = { searches: 0, cited: [], found: [] };
  const block = (content: unknown) => ({ type: "content_block_start", content_block: { type: "web_search_tool_result", content } });
  noteEvent(trace, block([{ url: "https://a.example/1", title: "A" }, { url: "javascript:alert(1)", title: "bad" }, { url: "https://a.example/1", title: "again" }, { url: "not a url" }]));
  expect(trace.found).toEqual([{ url: "https://a.example/1", title: "A" }]);
  noteEvent(trace, { type: "content_block_delta", delta: { type: "citations_delta", citation: { url: "https://b.example/", title: "B\n two" } } });
  noteEvent(trace, block({ type: "web_search_tool_result_error", error_code: "max_uses_exceeded" }));
  const text = searchText("Yes.", { ...trace, searches: 1 });
  expect(text).toContain("- B two: https://b.example/");
  expect(text).not.toContain("a.example");
  expect(text).toContain("max_uses_exceeded");
});
