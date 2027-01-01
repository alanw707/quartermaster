import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/** The app's own zoom, with a stand-in for the desktop window: what it is asked to show, and what is kept for the next launch. */
let browser: Browser;
let box: Sandbox;
let core: Served;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
  box = sandbox();
  core = await serve(box, {});
});
afterAll(async () => {
  await browser?.close();
  await core?.stop();
  box?.cleanup();
});

async function open(desktop: boolean): Promise<Page> {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  if (desktop) await page.addInitScript(`window.asked = []; window.__TAURI_INTERNALS__ = { invoke: async (command, args) => { if (command.endsWith("set_webview_zoom")) window.asked.push(args.value); } };`);
  await page.goto(core.open);
  if (desktop) await page.locator(".cc-top").getByRole("button", { name: "Sessions" }).click();
  await page.locator("#sidebar").waitFor();
  return page;
}
const asked = (page: Page) => page.evaluate("window.asked") as Promise<number[]>;
const kept = () => { try { return JSON.parse(readFileSync(join(box.home, "config.json"), "utf8")).desktop?.zoom; } catch { return undefined; } };
const appearance = async (page: Page) => {
  await page.getByRole("button", { name: "App menu" }).click();
  await page.locator("#app-menu").getByRole("link", { name: "Settings", exact: true }).click();
  await page.locator(".settings-sections").getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByRole("group", { name: "Design" }).waitFor();
};

test("Ctrl and +, - or 0 sizes the window, Settings shows it, and the next launch starts at it", async () => {
  let page = await open(true);
  await page.keyboard.press("Control+=");
  await page.keyboard.press("Control+Shift++");
  await eventually("two sizes up", async () => (await asked(page)).at(-1) === 1.25);
  await eventually("kept", () => kept() === 1.25);
  await appearance(page);
  expect(await page.getByRole("radio", { name: "125%" }).isChecked()).toBe(true);
  await page.getByRole("radio", { name: "200%" }).check({ force: true });
  await eventually("kept from Settings", () => kept() === 2);
  await page.close();

  page = await open(true);
  await eventually("shown at launch", async () => (await asked(page)).join() === "2");
  await page.keyboard.press("Control+-");
  await eventually("one down", () => kept() === 1.75);
  await page.keyboard.press("Control+0");
  await eventually("back to Windows' own size, with nothing left in the file", () => kept() === undefined);
  await page.close();
}, 40000);

test("a browser keeps its own zoom", async () => {
  const page = await open(false);
  await appearance(page);
  expect(await page.getByRole("group", { name: "Size" }).count()).toBe(0);
  await page.close();
}, 20000);
