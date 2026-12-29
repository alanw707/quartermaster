import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve } from "./harness.ts";

test("smooth replies show intermediate text even if the entire response arrives before a frame", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_APP_PID: String(process.pid), QM_WINDOW_GRAPHICS: "smooth" });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage({ reducedMotion: "no-preference" });
    await page.goto(core.open);
    const res = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }) });
    const { id } = await res.json() as { id: string };
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await input.waitFor();
    for (const [index, count] of [1, 15, 1, 1].entries()) {
      const length = index === 2 ? 3000 : 300;
      if (index === 3) await page.emulateMedia({ reducedMotion: "reduce" });
      const part = String(index).repeat(length / count);
      fake.script({ chunks: Array(count).fill(part) });
      await page.evaluate(`window.sizes = new Set(); window.observer = new MutationObserver(() => {
        const text = document.querySelectorAll('#live .reply .markdown')[${index}]?.textContent;
        if (text) window.sizes.add(text.trimEnd().length);
      }); window.observer.observe(document.querySelector('#live'), {childList:true,characterData:true,subtree:true})`);
      await input.fill(`sample ${index}`);
      await input.press("Enter");
      await page.locator("#live .reply .markdown:not([data-streaming])").nth(index).getByText(part.repeat(count), { exact: true }).waitFor();
      const sizes = await page.evaluate("window.observer.disconnect(); [...window.sizes]") as number[];
      expect(sizes.at(-1)).toBe(length);
      if (index === 3) expect(sizes).toEqual([length]);
      else {
        expect(sizes.length).toBeGreaterThan(1);
        expect(sizes.length).toBeLessThanOrEqual(12);
      }
    }
  } finally {
    await browser.close();
    await core.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
