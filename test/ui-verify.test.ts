import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The Verify button (milestone nine, ticket 01), driven in the installed Edge
 * through Playwright against the real `qm serve`: it runs the project's checks,
 * each result shows between turns, and a check needing approval asks in the page.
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

async function openLive(permissionLevel: string): Promise<string> {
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
  await page.locator(".foot-line .verification-line").waitFor();
  return id;
}

test("Run checks runs the checks: a check needing approval asks in the page, and each result shows with its output's end", async () => {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(
    join(box.work, ".quartermaster", "config.json"),
    JSON.stringify({ checks: { baseline: false, list: [{ name: "typecheck", command: "Write-Output 'no errors'; exit 0" }, { name: "tests", command: "Write-Output '1 failed'; exit 1" }] } }),
  );
  await openLive("ask");
  await page.locator(".foot-line .verification-line").click();
  const runChecks = page.locator("#drawer").getByRole("button", { name: "Run checks" });
  await runChecks.click();
  // Asked as a shell call is: the page's prompt, naming the check.
  const prompt = page.locator(".item.prompt").first();
  await prompt.getByText('(the check "typecheck")').waitFor();
  expect(await runChecks.isDisabled()).toBe(true);
  await prompt.getByRole("button", { name: "Allow", exact: true }).click();
  const second = page.locator(".item.prompt").nth(1);
  await second.getByText('(the check "tests")').waitFor();
  await second.getByRole("button", { name: "Allow", exact: true }).click();

  const passed = page.locator('.check-run[data-check="typecheck"]');
  const failed = page.locator('.check-run[data-check="tests"]');
  await failed.waitFor();
  expect(await passed.isVisible()).toBe(false);
  expect(await page.locator("#live .meta.checks:visible").count()).toBe(0);
  await page.keyboard.press("Control+o");
  await passed.waitFor();
  expect(await passed.getAttribute("class")).toContain("passed");
  expect(await failed.getAttribute("class")).toContain("failed");
  expect(await failed.locator("summary").textContent()).toMatch(/^check tests: failed, exit 1 /);
  await failed.locator("summary").click();
  expect(await failed.locator("pre").textContent()).toContain("1 failed");
  await page.getByText("not verified: tests failed (new).").waitFor();
  // Over: Run checks is offered again.
  await page.waitForFunction(`!Array.from(document.querySelectorAll('#drawer button')).find(b => b.textContent?.includes('Run checks'))?.disabled`);
}, 60_000);
