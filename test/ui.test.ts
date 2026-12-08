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

test("a past session repriced against a model picked from another provider's table", async () => {
  fake.script({ chunks: ["Hello from the fake."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } });
  const id = await session("say hello\n");
  core = await serve(box);
  await page.goto(core.open);
  await page.locator("#sessions tbody tr", { hasText: id }).getByRole("link", { name: id }).click();

  await page.getByRole("link", { name: "Reprice" }).click();
  await page.getByLabel("Model").selectOption({ label: "copilot / claude-haiku-4.5" });
  await page.getByRole("button", { name: "Reprice" }).click();

  const total = page.locator("#repricing tbody tr", { hasText: "total" });
  await total.waitFor();
  // 1000*100 + 200*500 + 5100*10 + 300*125 credits per million, beside the session's own cost.
  expect(await total.textContent()).toContain("0.288500 (copilot, credits) = $0.002885 (copilot, USD)");
  expect(await total.textContent()).toContain("$0.008655 (anthropic, USD)");
  expect(await page.getByRole("note").first().textContent()).toContain("cannot tell whether claude-haiku-4.5 would have done the work as well");

  // An unpriced model is not offered.
  expect(await page.getByLabel("Model").locator("option", { hasText: "gpt-5.3-codex-spark" }).count()).toBe(0);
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
