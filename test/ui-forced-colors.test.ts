import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve } from "./harness.ts";

/** Windows' high contrast (#111): it takes away backgrounds, so what a background alone said is said by an outline. */
test("in high contrast the current session and settings page are marked, and a bar's parts keep their colours", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(8000);
    await page.emulateMedia({ forcedColors: "active" });
    await page.goto(core.open);
    const made = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
    const { id } = (await made.json()) as { id: string };
    const outline = (selector: string) => page.locator(selector).first().evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).outlineStyle);
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    await page.locator("#composer textarea").waitFor();
    expect(await outline(".session-item.current")).toBe("solid");

    fake.script({ chunks: ["Hello."] });
    await page.locator("#composer textarea").fill("Hi");
    await page.locator("#composer textarea").press("Enter");
    await page.locator("#live").getByText("Hello.", { exact: true }).waitFor();
    await page.locator(".context-figure").click();
    await page.locator("#drawer .swatch").first().waitFor();
    const colours = await page.locator("#drawer .swatch").evaluateAll((all) => all.map((el) => el.ownerDocument.defaultView!.getComputedStyle(el).backgroundColor));
    expect(new Set(colours).size).toBeGreaterThan(2);

    await page.getByRole("button", { name: "App menu" }).click();
    await page.locator("#app-menu").getByRole("link", { name: "Settings", exact: true }).click();
    await page.locator('.settings-sections [aria-pressed="true"]').waitFor();
    expect(await outline('.settings-sections [aria-pressed="true"]')).toBe("solid");
    expect(await outline('.settings-sections [aria-pressed="false"]')).toBe("none");
  } finally {
    await browser.close();
    await core.stop();
    await fake.stop();
    box.cleanup();
  }
}, 40_000);
