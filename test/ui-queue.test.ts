import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Steering and follow-ups in the app (milestone five, ticket 05), driven in
 * the installed Edge through Playwright against the real `qm serve` with the
 * fake provider: while a turn runs, Enter queues a steer and Ctrl+Enter a
 * follow-up; each waits as a chip above the composer, to edit or remove; Stop
 * hands the queue back to the composer.
 *
 * `bun run test:ui` runs these with the other page tests.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  page = await browser.newPage();
});

afterEach(async () => {
  fake.release();
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

/** The core, the page on it, and a live session started through the API, open in its tab. */
async function openLive(permissionLevel = "allow-edits"): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel }),
  });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as any).id;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();
  await composer().waitFor();
  return id;
}

const composer = () => page.getByRole("textbox", { name: "Message", exact: true });
const chips = () => page.locator("#queue .chip");
const lastUserText = (n: number) => {
  const messages = fake.requests[n]!.json.messages as any[];
  const content = messages.at(-1).content;
  return typeof content === "string" ? content : content.map((part: any) => part.text).join("");
};

/** Type a message and press the key that sends or queues it. */
async function enter(text: string, key = "Enter") {
  await composer().click();
  await page.keyboard.type(text);
  await page.keyboard.press(key);
}

/** Wait until the chips read `texts`, in order. */
async function chipsRead(texts: string[]) {
  for (const deadline = Date.now() + 5_000; ; await Bun.sleep(25)) {
    const shown = await chips().locator(".chip-text").allTextContents();
    if (JSON.stringify(shown) === JSON.stringify(texts)) return;
    if (Date.now() > deadline) expect(shown).toEqual(texts);
  }
}

test("Steer interrupts an unfinished reply immediately and Queue stays editable", async () => {
  fake.script({ chunks: ["First ", "obsolete."], holdLast: true }, { chunks: ["Steered ", "reply."], holdLast: true }, { chunks: ["Follow-up reply."] });
  await openLive();
  await enter("start");
  await page.locator("#live").getByText("First").waitFor();
  await enter("look in lib");
  await page.locator("#live").getByText("Steered", { exact: true }).waitFor({ timeout: 4500 });
  expect(fake.requests).toHaveLength(2);
  expect(await composer().inputValue()).toBe("");
  await enter("then write tests", "Control+Enter");
  await enter("drop this", "Control+Enter");
  await chipsRead(["then write tests", "drop this"]);
  expect(await chips().locator(".kind").allTextContents()).toEqual(["queued", "queued"]);
  await chips().getByRole("button", { name: "drop this", exact: true }).click();
  const edit = page.getByLabel("Edit queued message");
  await edit.fill("remove this");
  await edit.press("Enter");
  await chipsRead(["then write tests", "remove this"]);
  // × removes one.
  await page.getByRole("button", { name: "Remove queued message: remove this" }).click();
  await chipsRead(["then write tests"]);
  expect(fake.requests).toHaveLength(2);

  fake.release();
  await page.locator("#live").getByText("Follow-up reply.").waitFor();
  expect(await page.locator("#live").innerText()).not.toContain("obsolete.");
  expect(fake.requests).toHaveLength(3);
  expect(lastUserText(1)).toBe("look in lib");
  expect(lastUserText(2)).toBe("then write tests");
  expect(JSON.stringify(fake.requests.map((r) => r.json))).not.toContain("drop this");
  await chipsRead([]);
  // Each shows in the exchange as it was delivered, marked.
  const who = await page.locator("#live .item.user .who").allTextContents();
  expect(who).toEqual(["you", "you (steer)", "you (queued)"]);
}, 30_000);

test("Stop hands the queued messages back to the composer, after what is written there", async () => {
  fake.script({ chunks: ["Working ", "on it."], holdLast: true });
  await openLive();

  await enter("start");
  await page.locator("#live").getByText("Working").waitFor();
  await enter("first steer", "Control+Enter");
  await enter("a follow-up", "Control+Enter");
  await chipsRead(["first steer", "a follow-up"]);
  await composer().click();
  await page.keyboard.type("half written");

  await page.getByRole("button", { name: "Interrupt" }).click();
  await chipsRead([]);
  for (const deadline = Date.now() + 5_000; (await composer().inputValue()) === "half written" && Date.now() < deadline; ) await Bun.sleep(25);
  expect(await composer().inputValue()).toBe("half written\n\nfirst steer\n\na follow-up");
  expect(fake.requests).toHaveLength(1);
}, 30_000);

test("with no turn running, Ctrl+Enter sends as Enter does", async () => {
  fake.script({ chunks: ["Sent."] });
  await openLive();

  await enter("hello", "Control+Enter");
  await page.locator("#live").getByText("Sent.").waitFor();
  expect(lastUserText(0)).toBe("hello");
  expect(await chips().count()).toBe(0);
}, 30_000);

for (const accepted of [true, false]) {
  test("typing during a delayed " + (accepted ? "queue acknowledgement" : "queue refusal") + " keeps the next draft separate", async () => {
    fake.script({ chunks: ["Working ", "on it."], holdLast: true });
    await openLive();
    await enter("start");
    await page.locator("#live").getByText("Working").waitFor();
    const gate = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    await page.route("**/queue", async route => {
      const response = accepted ? await route.fetch() : undefined;
      pending.resolve();
      await gate.promise;
      if (response) await route.fulfill({ response });
      else await route.fulfill({ status: 409, json: { error: "Queue refused this message" } });
    });
    const ack = page.waitForResponse(r => r.url().endsWith("/queue"));
    try {
      await enter("first message", "Control+Enter");
      await pending.promise;
      await composer().click();
      await page.keyboard.type("next draft");
      expect(await composer().inputValue()).toBe("next draft");
      await composer().press("Enter");
    } finally {
      gate.resolve();
      await ack;
    }
    if (accepted) {
      await chipsRead(["first message"]);
    } else {
      await page.getByText("Queue refused this message", { exact: true }).waitFor();
      expect(await chips().count()).toBe(0);
    }
    expect(await composer().inputValue()).toBe(accepted ? "next draft" : "first message\n\nnext draft");
    expect(fake.requests).toHaveLength(1);
  }, 30_000);
}

test("Queue waits but Steer reaches the model while the original shell is still running", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "watch", name: "shell", input: { command: "echo watching; Start-Sleep 20", timeout: 60 } } },
    { chunks: ["Changed direction."] },
    { chunks: ["Now the queued task."] },
  );
  await openLive("yolo");
  await enter("watch it");
  await page.locator("#live .tool pre").filter({ hasText: "watching" }).first().waitFor({ timeout: 6000 });
  await enter("afterwards", "Control+Enter");
  await chipsRead(["afterwards"]);
  expect(fake.requests).toHaveLength(1);
  await enter("change course");
  await page.locator(".team-strip").waitFor({ timeout: 4000 });
  await page.locator("#live").getByText("Now the queued task.").waitFor({ timeout: 4000 });
  expect(lastUserText(1)).toContain("change course");
  expect(lastUserText(1)).not.toContain("afterwards");
  expect(lastUserText(2)).toContain("afterwards");
  const activity = page.locator(".team-strip");
  await page.setViewportSize({ width: 1100, height: 800 });
  expect((await activity.boundingBox())!.x).toBeCloseTo((await page.locator("#composer").boundingBox())!.x, 0);
  const expectStripGap = async () => {
    const exchange = (await page.locator(".exchange-pane").boundingBox())!;
    const strip = (await activity.boundingBox())!;
    expect(strip.y - (exchange.y + exchange.height)).toBeGreaterThanOrEqual(8);
  };
  await expectStripGap();
  await page.setViewportSize({ width: 1800, height: 900 });
  const leftOfComposer = async () => {
    await activity.locator(".team-card-tasks").waitFor();
    const card = (await activity.boundingBox())!;
    const layout = (await page.locator(".live-layout").boundingBox())!;
    const composerBox = (await page.locator("#composer").boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(layout.x);
    expect(card.x + card.width).toBeLessThan(composerBox.x);
  };
  await leftOfComposer();
  await page.locator(".sidebar-toggle").click();
  await leftOfComposer();
  const layout = page.locator(".live-layout");
  const breakpoint = await layout.evaluate(el => 82 * parseFloat(el.ownerDocument.defaultView!.getComputedStyle(el.ownerDocument.documentElement).fontSize));
  const frame = 1800 - (await layout.boundingBox())!.width;
  await page.setViewportSize({ width: Math.round(breakpoint + frame - 1), height: 900 });
  await activity.locator(".team-card-tasks").waitFor({ state: "hidden" });
  await expectStripGap();
  await page.setViewportSize({ width: Math.ceil(breakpoint + frame), height: 900 });
  await leftOfComposer();
  await page.setViewportSize({ width: 2200, height: 900 });
  await activity.press("Enter");
  await page.locator(".team-map").getByText("Background command #1").waitFor({ timeout: 3000 });
  await activity.locator(".team-card-tasks").waitFor({ state: "hidden" });
  expect((await layout.boundingBox())!.width).toBeGreaterThanOrEqual(breakpoint);
  expect((await activity.boundingBox())!.x).toBeCloseTo((await page.locator("#composer").boundingBox())!.x, 0);
  expect(await layout.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "Close tools" }).click();
  await leftOfComposer();
}, 30000);

test("the chief responds before a delegated worker finishes and receives its report exactly once", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "review", name: "delegate", input: { jobs: [{ brief: "Review the index" }] } } },
    { chunks: ["Reviewing ", "index complete."], holdLast: true },
    { chunks: ["I changed direction."] },
    { chunks: ["I have the report."] },
  );
  const id = await openLive();
  await enter("start review");
  await page.locator(".team-strip").getByText(/Writing/).filter({ visible: true }).waitFor({ timeout: 6000 });
  await enter("prioritize search");
  await page.locator("#live").getByText("I changed direction.").waitFor({ timeout: 4500 });
  expect(lastUserText(2)).toContain("prioritize search");
  expect(await page.locator(".team-strip").count()).toBe(1);
  fake.release();
  await page.locator("#live").getByText("I have the report.").waitFor({ timeout: 6000 });
  expect(lastUserText(3)).toContain("index complete.");
  expect(fake.requests).toHaveLength(4);
  expect((await core!.json(`/api/sessions/${id}/combined`)).calls).toHaveLength(1);
}, 30000);

test("repeated steering keeps workers alive until Stop and returns queued text", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "review", name: "delegate", input: { jobs: [{ brief: "Review the menu" }] } } },
    { chunks: ["Inspecting ", "menu."], holdLast: true },
    { chunks: ["First redirect."] },
    { chunks: ["Second redirect."] },
    { chunks: ["Ready again."] },
  );
  await openLive();
  await enter("review");
  await page.locator(".team-strip").getByText(/Writing/).filter({ visible: true }).waitFor({ timeout: 6000 });
  await enter("wait for approval", "Control+Enter");
  await enter("focus on search");
  await page.locator("#live").getByText("First redirect.").waitFor({ timeout: 5000 });
  await enter("focus on accessibility");
  await page.locator("#live").getByText("Second redirect.").waitFor({ timeout: 5000 });
  await chipsRead(["wait for approval"]);
  await page.getByRole("button", { name: "Interrupt" }).click();
  await chipsRead([]);
  expect(await composer().inputValue()).toBe("wait for approval");
  fake.release();
  await composer().fill("try again");
  await composer().press("Enter");
  await page.locator("#live").getByText("Ready again.").waitFor({ timeout: 5000 });
  expect(fake.requests).toHaveLength(5);
  expect(lastUserText(4)).toBe("try again");
}, 30000);
