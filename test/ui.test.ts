import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { basename } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The page served by `qm serve`, driven in the installed Edge through
 * Playwright's library (no browser is downloaded). The core is the real
 * `qm serve`, from source or the executable under QM_CLI. Layout is not
 * asserted; what a user can read and click is.
 *
 * `bun run test:ui` runs only these tests.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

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
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

async function session(input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(SONNET, input, { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

test("the page opened with the token lists a past session, and opens its conversation and cost table", async () => {
  fake.script({ chunks: ["Hello from the fake."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } });
  const id = await session("say hello\n");
  core = await serve(box);

  await page.goto(core.open);

  const row = page.locator("#sessions tbody tr", { hasText: id });
  await row.waitFor();
  expect(await row.textContent()).toContain("$0.008655 (anthropic, USD)");
  // The token does not stay in the address bar.
  expect(page.url()).not.toContain(core.token);

  await row.getByRole("link", { name: id }).click();
  await page.locator("#conversation").getByText("Hello from the fake.").waitFor();
  expect(await page.locator("#conversation").textContent()).toContain("say hello");
  const total = page.locator("#cost tbody tr", { hasText: "total" });
  expect(await total.textContent()).toContain("$0.008655 (anthropic, USD)");
}, 30_000);

test("the page without the token shows no sessions and says why", async () => {
  fake.script({ chunks: ["Hi."], usage: { input: 10, output: 2 } });
  const id = await session("hi\n");
  core = await serve(box);

  await page.goto(core.address + "/");

  await page.getByRole("alert").waitFor();
  expect(await page.getByRole("alert").textContent()).toContain("token");
  expect(await page.content()).not.toContain(id);
}, 30_000);
