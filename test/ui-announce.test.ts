import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * What a screen reader is told (#111): the words that land in the page's live regions, in order, "!" before
 * those read out at once. No screen reader runs here: this is what the page hands to one.
 */
let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_SUGGESTIONS: "0" });
  page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.addInitScript(`window.heard = []; new MutationObserver(all => { for (const one of all) for (const node of one.addedNodes) {
    const region = one.target.nodeType === 1 && one.target.closest(".announcer [aria-live]");
    if (region) heard.push((region.getAttribute("aria-live") === "assertive" ? "! " : "") + node.textContent);
  } }).observe(document, { subtree: true, childList: true });`);
  await page.goto(core.open);
});
afterAll(async () => {
  await browser?.close();
  await core?.stop();
  await fake?.stop();
  box?.cleanup();
});

const post = (path: string, body: object) => core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const start = async (permissionLevel: string) => ((await (await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel })).json()) as { id: string }).id;
const open = (id: string) => page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
const send = async (text: string) => { const box = page.locator("#composer textarea"); await box.fill(text); await box.press("Enter"); };
const heard = async (words: string) => {
  await eventually(`"${words}" announced`, async () => (await page.evaluate("heard") as string[]).some((each) => each.includes(words)), { state: async () => JSON.stringify(await page.evaluate("heard")) } as never);
  return await page.evaluate("heard.splice(0)") as string[];
};

test("a reply, a question that stops the work, and another session's are each told, without moving the focus", async () => {
  const asking = await start("ask");
  const other = await start("yolo");
  await open(asking);
  fake.script({ chunks: ["All **12** ", "tests pass."] });
  await send("Run the tests");
  expect(await heard("tests pass")).toEqual(["Working.", "Quartermaster: All 12 tests pass."]);

  fake.script({ chunks: [], toolUse: { name: "shell", input: { command: "Write-Output hi" } } }, { chunks: ["Done."] });
  await send("Say hi");
  const [, question] = await heard("Press Enter in the message box");
  expect(question).toStartWith("! ");
  expect(question).toContain("Write-Output hi");
  expect(await page.locator("#composer textarea").evaluate((el) => el === el.ownerDocument.activeElement)).toBe(true);

  // Looking at another session: the first is told of by its name, not read out.
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await heard("Done.");
  await open(other);
  fake.script({ chunks: ["Private to the first."] });
  expect((await post(`/api/sessions/${asking}/messages`, { text: "again" })).status).toBe(202);
  expect(await heard("has replied")).toEqual(["Run the tests has replied."]);
}, 40_000);

test("a blocked goal is told at once, as the goal's question", async () => {
  await open(await start("yolo"));
  await page.evaluate("heard.length = 0");
  fake.script({ chunks: ["BLOCKED: Which phases?"] });
  await send("goal: next phase");
  expect(await heard("Which phases?")).toEqual(["Working.", "! Goal: Awaiting your answer. Which phases?"]);
}, 30_000);
