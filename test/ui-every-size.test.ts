import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * #121: the main screens from the narrowest supported window to a wide one. Nothing readable or
 * usable lies past the window's sides, no page scrolls sideways, and pages start at one left edge.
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
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  // With no session yet, Sessions is the first-run screen.
  const made = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" }) });
  expect(made.status).toBe(201);
  page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  page.setDefaultTimeout(8000);
  await page.goto(core.open);
});
afterAll(async () => {
  await browser?.close();
  await core?.stop();
  await fake?.stop();
  box?.cleanup();
});

const menu = async (name: string) => {
  await page.getByRole("button", { name: "App menu" }).click();
  await page.locator("#app-menu").getByRole("link", { name, exact: true }).click();
};

test("the main pages fit every window from 320 to 1920 px and share one left edge", async () => {
  const pages: Record<string, () => Promise<unknown>> = {
    "New session": async () => { await page.getByRole("link", { name: "New session" }).first().click(); await page.locator("#new-session-form select[name=model] option").first().waitFor({ state: "attached" }); },
    Sessions: () => menu("Sessions"),
    Projects: () => menu("Projects"),
    "Storage & maintenance": () => menu("Storage & maintenance"),
    Settings: () => menu("Settings"),
  };
  for (const [name, open] of Object.entries(pages)) {
    await page.setViewportSize({ width: 1280, height: 720 });
    await open();
    await page.locator("#view h2").first().getByText(name, { exact: true }).waitFor();
    for (const width of [320, 768, 1280, 1920]) {
      await page.setViewportSize({ width, height: 720 });
      const seen = await page.evaluate(`(() => {
        const view = document.querySelector("#view");
        const past = [...view.querySelectorAll("button, a, input, select, textarea, h2, p")].filter(e => {
          const r = e.getBoundingClientRect();
          return r.width > 1 && (r.right > innerWidth + 1 || r.left < -1);
        }).map(e => e.tagName + " " + (e.innerText || e.name || "").slice(0, 40));
        return { past, sideways: view.scrollWidth - view.clientWidth, left: Math.round(view.querySelector("h2").getBoundingClientRect().left - view.getBoundingClientRect().left) };
      })()`) as { past: string[]; sideways: number; left: number };
      expect({ name, width, past: seen.past, sideways: seen.sideways }).toEqual({ name, width, past: [], sideways: 0 });
      if (name !== "Settings") expect({ name, width, left: seen.left }).toEqual({ name, width, left: 24 });
    }
  }
  await page.setViewportSize({ width: 1920, height: 720 });
  await page.getByRole("link", { name: "New session" }).first().click();
  // A line of text stays readable: the box is as wide as the conversation, not the window.
  expect((await page.locator(".home-question").boundingBox())!.width).toBeLessThanOrEqual(46 * 16);
}, 60000);

test("letters typed straight after Ctrl+K all reach the search", async () => {
  for (const width of [1280, 768]) {
    await page.setViewportSize({ width, height: 720 });
    await page.evaluate("document.activeElement?.blur()");
    await page.keyboard.press("Control+k");
    await page.keyboard.type("cost");
    expect(await page.locator("#find-session").inputValue()).toBe("cost");
    await page.locator("#find-session").fill("");
    await page.keyboard.press("Escape");
  }
}, 30000);

test("the answer starts at the message box's edge, and the session menu stays inside the window", async () => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator("#sidebar .session-item").first().getByRole("link").click();
  fake.script({ chunks: ["Hello there."] });
  await page.locator("#field-message").fill("hi");
  await page.locator("#field-message").press("Enter");
  await page.locator(".working-line.last").waitFor();
  for (const width of [320, 512, 1024, 1280]) {
    await page.setViewportSize({ width, height: 640 });
    // Both edges read in one go, once the page has settled at its new size.
    const edges = () => page.evaluate(`[".turn .item.reply", ".composer-box"].map((each) => Math.round([...document.querySelectorAll(each)].at(-1).getBoundingClientRect().x))`) as Promise<number[]>;
    let last: number[] = [];
    await eventually(`the answer at the message box's edge at ${width} px`, async () => {
      const [before, now] = [last, (last = await edges())];
      return now[0] === now[1] && before.join() === now.join();
    }, { timeout: 5000 });
    await page.getByRole("button", { name: "Session menu" }).click();
    const menuBox = (await page.locator("#session-menu").boundingBox())!;
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width);
    await page.keyboard.press("Escape");
  }
}, 30000);
