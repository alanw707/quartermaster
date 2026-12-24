import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

const KEY = "sk-ant-test-0000-not-a-real-key";

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;
/** Every API call the page made, in order. */
let asked: string[];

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
  asked = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) asked.push(`${request.method()} ${url.pathname}`);
  });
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
async function openLive(): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" }),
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
async function shows(options: Locator, texts: string[]): Promise<void> {
  for (const deadline = Date.now() + 5_000; ; await Bun.sleep(25)) {
    const shown = await options.allTextContents();
    if (JSON.stringify(shown) === JSON.stringify(texts)) return;
    if (Date.now() > deadline) expect(shown).toEqual(texts);
  }
}
/** The messages the fake provider was sent, in its last request, as text. */
const lastUserText = () => {
  const messages = fake.requests.at(-1)!.json.messages as any[];
  const last = messages.at(-1)!;
  return typeof last.content === "string" ? last.content : last.content.map((part: any) => part.text ?? "").join("");
};

test("@ completes paths in the session's folder by keyboard alone, and the mention is sent as the path text", async () => {
  const put = (path: string) => {
    mkdirSync(join(box.work, path, ".."), { recursive: true });
    writeFileSync(join(box.work, path), "x\n");
  };
  writeFileSync(join(box.work, ".gitignore"), "*.log\n");
  put("src/app.ts");
  put("src/apply.ts");
  put("src/lib/util.ts");
  put("notes.log");
  fake.script({ chunks: ["Looked."] });
  await openLive();

  const menu = page.getByRole("listbox", { name: "Files" });
  const options = menu.getByRole("option");
  await composer().click();
  await page.keyboard.type("look at @src/ap");
  await shows(options, ["src/app.ts", "src/apply.ts"]);
  expect(await options.first().getAttribute("aria-selected")).toBe("true");
  // ↓ moves the choice (and wraps); Enter picks it.
  await page.keyboard.press("ArrowDown");
  expect(await options.nth(1).getAttribute("aria-selected")).toBe("true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  expect(await composer().inputValue()).toBe("look at @src/apply.ts ");
  await menu.waitFor({ state: "detached" });

  // A folder picked with Tab goes on to its entries; ignored files never show.
  await page.keyboard.type("and @");
  await options.first().waitFor();
  expect(await options.allTextContents()).not.toContain("notes.log");
  await page.keyboard.type("src/l");
  await shows(options, ["src/lib/", "src/lib/util.ts"]);
  await page.keyboard.press("Tab");
  expect(await composer().inputValue()).toBe("look at @src/apply.ts and @src/lib/");
  await menu.getByRole("option", { name: "src/lib/util.ts" }).waitFor();
  // Esc closes the menu; Enter then sends.
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  expect(await composer().inputValue()).toBe("look at @src/apply.ts and @src/lib/");
  await page.keyboard.press("Enter");
  await page.locator("#live").getByText("Looked.").waitFor();
  expect(lastUserText()).toBe("look at @src/apply.ts and @src/lib/");
  expect(asked.filter((a) => a.endsWith("/files")).length).toBeGreaterThan(0);
}, 30_000);

for (const action of ["move caret", "change query"]) {
  test(`stale completion cannot change draft after ${action}`, async () => {
    writeFileSync(join(box.work, "apple.txt"), "fixture");
    await openLive();
    const input = composer();
    await input.fill("look at @ap");
    await page.getByRole("listbox", { name: "Files" }).getByRole("option").first().waitFor();
    if (action === "move caret") await input.press("Home");
    else {
      await page.route("**/files?*", () => {});
      await input.press("z");
    }
    await input.press("Tab");
    expect(await input.inputValue()).toBe(action === "move caret" ? "look at @ap" : "look at @apz");
  });
}
