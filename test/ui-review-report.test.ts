import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve } from "./harness.ts";

/**
 * A reply that is wholly a Standards and Spec review report is folded behind its "Review total" line, live and as
 * recorded; a reply with other text in it is drawn as written.
 */

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ channel: "msedge" }); });
afterAll(async () => { await browser.close(); });

const report = "## Standards\nNo documented violations.\n\n## Spec\nNo gaps found.\n\n"
  + "Review total: two standards suggestions resolved, zero spec findings.";

test("a review report folds behind its total; other replies are drawn whole", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  try {
    fake.script({ chunks: [report.slice(0, 30), report.slice(30)] }, { chunks: [`Released 0.5.22.\n\n${report}`] });
    await page.goto(core.open);
    const created = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
    const { id } = await created.json() as { id: string };
    const open = () => page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    await open();
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    for (const text of ["review", "release"]) {
      await input.fill(text);
      await input.press("Enter");
      await page.locator(".working-line.last").waitFor();
    }
    const live = page.locator("#live");
    await live.getByText("Released 0.5.22.").waitFor();

    const check = async () => {
      const folds = live.locator("details.review-report");
      // Only the reply that is wholly the report is folded; the one with the release note in it is drawn whole.
      expect(await folds.count()).toBe(1);
      const fold = folds.first();
      expect(await fold.getAttribute("open")).toBeNull();
      expect(await fold.locator("> summary").textContent()).toBe("Review total: two standards suggestions resolved, zero spec findings.");
      expect(await fold.getByText("No gaps found.").isVisible()).toBe(false);
      await fold.locator("> summary").click();
      await fold.getByText("No gaps found.").waitFor();
      expect(await live.getByText("Released 0.5.22.").isVisible()).toBe(true);
    };
    await check();
    // As recorded: the page drawn again from the session's record.
    await page.goto(core.open);
    await open();
    await live.getByText("Released 0.5.22.").waitFor();
    await check();
  } finally {
    await page.close();
    await core.stop();
    await fake.stop();
    box.cleanup();
  }
}, 60_000);
