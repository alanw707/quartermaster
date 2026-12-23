import { afterEach, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { suggestionIn, suggestionPrompt } from "../src/suggest.ts";
import { planRequest } from "../src/plan-draft.ts";
import { checkRecord } from "../src/rebuild-check.ts";
import type { SessionEvent } from "../src/record.ts";

/** The suggested next message (ADR-0033): a small request of its own after a reply, offered in the empty message box. */
let box: Sandbox;
let fake: FakeProvider;
let core: Served;
let browser: Browser | undefined;

beforeEach(async () => {
  box = sandbox();
  fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
});
afterEach(async () => { await browser?.close(); browser = undefined; await core?.stop(); await fake.stop(); box.cleanup(); });

const post = (path: string, body: object = {}) =>
  core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const record = () => box.records()[0]! as unknown as SessionEvent[];
const of = (type: string) => record().filter((e) => e.type === type) as any[];
const SUGGESTS = "Developer's last message";

async function start(): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_SUGGESTIONS: "1" });
  return ((await (await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" })).json()) as { id: string }).id;
}
async function turn(id: string, text: string, turns: number): Promise<void> {
  expect((await post(`/api/sessions/${id}/messages`, { text })).status).toBe(202);
  await eventually("the turn", () => of("turn_usage").filter((e) => !e.aside).length === turns);
  await eventually("the session is idle", async () => !(await core.json(`/api/sessions/${id}/run`)).busy);
}
const suggest = async (id: string) => ((await (await post(`/api/sessions/${id}/suggestion`)).json()) as { text: string | null }).text;

test("a suggestion holds the last message and reply only; it is recorded, counted in the cost and no turn of its own", async () => {
  const id = await start();
  fake.script({ chunks: ["First answer."] }, { chunks: ["Shall I merge it?"], usage: { input: 900, output: 20 } });
  await turn(id, "an older secret", 1);
  await turn(id, "is it ready?", 2);
  fake.script({ chunks: ['"Yes, merge it"'], usage: { input: 200, output: 6 } });
  expect(await suggest(id)).toBe("Yes, merge it");
  // Another page of the same session is given the same one.
  expect(await suggest(id)).toBe("Yes, merge it");
  expect(fake.requests).toHaveLength(3);
  const sent = JSON.stringify(fake.requests[2]!.json);
  expect(sent).toContain("is it ready?");
  expect(sent).toContain("Shall I merge it?");
  expect(sent).not.toContain("an older secret");
  expect(fake.requests[2]!.json.tools ?? []).toEqual([]);

  expect(of("request").at(-1).purpose).toBe("suggestion");
  expect(of("suggestion")[0]).toMatchObject({ text: "Yes, merge it", message: { usage: { input: 200, output: 6 } } });
  expect(of("turn_usage").at(-1)).toMatchObject({ aside: "suggestion", turn: 2, logicalTurn: 2, requests: 1, tokens: { input: 200, output: 6 } });
  expect(checkRecord(record())).toEqual([]);
  const { requests } = await core.json(`/api/sessions/${id}/requests`);
  expect(requests.at(-1)).toMatchObject({ purpose: "suggestion", turn: 2, stop: "stop" });

  // The conversation goes on as if it had not been asked.
  fake.script({ chunks: ["Merged."] });
  await turn(id, "yes", 3);
  expect(JSON.stringify(fake.requests[3]!.json.messages)).not.toContain("Yes, merge it");
  expect(of("turn_usage").at(-1)).toMatchObject({ turn: 3, logicalTurn: 3 });
});

test("a message sent meanwhile is not held up by a suggestion, and nothing is suggested", async () => {
  const id = await start();
  fake.script({ chunks: ["Answer."] });
  await turn(id, "first", 1);
  fake.script({ chunks: ["a", "b"], chunkDelayMs: 20_000, match: SUGGESTS }, { chunks: ["Second answer."] });
  const waiting = suggest(id);
  await eventually("the suggestion's request", () => fake.requests.length === 2);
  const asked = performance.now();
  await turn(id, "second", 2);
  expect(performance.now() - asked).toBeLessThan(8000);
  expect(await waiting).toBeNull();
  expect(checkRecord(record())).toEqual([]);
});

test("switched off, or at a reached budget, nothing is asked", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ desktop: { suggestions: false } }));
  const id = await start();
  fake.script({ chunks: ["Answer."] });
  await turn(id, "first", 1);
  expect(await suggest(id)).toBeNull();
  expect(fake.requests).toHaveLength(1);
});

test("only a short single line is a suggestion, and only after a finished reply", () => {
  const reply = (text: string, stopReason = "stop") => ({ role: "assistant", content: [{ type: "text", text }], stopReason }) as any;
  expect(suggestionIn(reply("run the tests"))).toBe("run the tests");
  for (const text of ["NONE", "none.", "", "two\nlines", "/end", "x".repeat(161)]) expect(suggestionIn(reply(text))).toBeUndefined();
  expect(suggestionIn(reply("cut off", "length"))).toBeUndefined();
  const asked = { role: "user", content: [{ type: "text", text: "hi" }] };
  expect(suggestionPrompt([asked, reply("hello")])).toContain("hello");
  expect(suggestionPrompt([asked, reply("hel", "aborted")])).toBeUndefined();
  expect(suggestionPrompt([asked])).toBeUndefined();
  // Setting up a run: the developer's words go, not the instructions sent with them; a plan's next step is its Start.
  const planning = { role: "user", content: [{ type: "text", text: planRequest({ kind: "goal" }, "Make it faster", undefined, []) }] };
  expect(suggestionPrompt([planning, reply("Which page?")])).toBe("Developer's last message:\nMake it faster\n\nAgent's reply:\nWhich page?");
  expect(suggestionPrompt([planning, reply('Here.\n```qm-plan\n{"kind":"goal","goal":"x","criteria":["y"]}\n```')])).toBeUndefined();
});

test("in the app it shows in the empty box: Tab takes it without sending, Escape and typing put it away", async () => {
  const id = await start();
  browser = await chromium.launch({ channel: "msedge" });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(core.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  const input = page.locator("#field-message");
  const placeholder = () => input.getAttribute("placeholder");
  const say = async (text: string, reply: string, suggestion: string) => {
    fake.script({ chunks: [reply] }, { chunks: [suggestion], match: SUGGESTS });
    await input.fill(text);
    await input.press("Enter");
    await page.getByText(reply, { exact: true }).waitFor();
    await eventually("the suggestion", async () => (await placeholder())?.startsWith(suggestion));
  };
  await say("is it ready?", "Shall I merge it?", "yes, merge it");
  const before = fake.requests.length;
  await input.press("Tab");
  expect(await input.inputValue()).toBe("yes, merge it");
  expect(await page.evaluate("document.activeElement?.id")).toBe("field-message");
  expect(fake.requests).toHaveLength(before);

  await say("again", "Anything else?", "no, thanks");
  await input.press("Escape");
  expect(await placeholder()).toBe("Message · @ file · / command");
  // Put away, Tab moves on as it always did.
  await input.press("Tab");
  expect(await input.inputValue()).toBe("");
  expect(await page.evaluate("document.activeElement?.id")).not.toBe("field-message");
}, 60_000);
