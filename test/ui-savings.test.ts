import { expect, test } from "bun:test";
import { basename } from "node:path";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Served } from "./harness.ts";

test("Usage recovers from a transient savings 503 without reopening the drawer", async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  const fake = startFakeProvider();
  const box = sandbox();
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script({ chunks: ["Done"], usage: { input: 100, output: 20 } });
    const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"],
      "hello\n", { QM_ANTHROPIC_BASE_URL: fake.url });
    expect(result.code).toBe(0);
    const id = basename(box.recordFiles()[0]!, ".jsonl");
    core = await serve(box);
    const page = await browser.newPage();
    let attempts = 0;
    await page.route(`**/sessions/${id}/savings`, route => ++attempts === 1
      ? route.fulfill({ status: 503, json: { error: "Savings unavailable for this record" } })
      : route.continue());
    await page.goto(core.open);
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    await page.getByRole("button", { name: "Tools panel" }).click();
    await page.locator("#analysis-view").selectOption("usage");
    await page.locator("#drawer #context-now").waitFor();
    await page.locator("#drawer .context-savings summary").waitFor({ timeout: 5000 });
    expect(attempts).toBe(2);
  } finally {
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
