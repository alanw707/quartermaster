/** Exercise the desktop library without reading a real project or calling a model. */
import assert from "node:assert/strict";
import { sandbox, eventually } from "../test/harness.ts";
import { startFakeProvider } from "../test/fake-provider.ts";
import { desktopWindow } from "./bench-webview.ts";

const box = sandbox(), fake = startFakeProvider();
try {
  await box.run(["login","anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const app = await desktopWindow(box, fake.url, true, { QM_SUGGESTIONS: "0" }, false, undefined, "center");
  try {
    const { page } = app;
    page.setDefaultTimeout(10000);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const capture = async (view: string) => {
      if (!process.env.QM_BOT_SHOTS) return;
      for (const width of [1366, 390, 320]) {
        await page.setViewportSize({ width, height: 850 });
        await page.emulateMedia({ colorScheme: width > 600 ? "dark" : "light", reducedMotion: "reduce" });
        await page.waitForTimeout(230);
        if (view === "library" && width === 320) {
          const picker = page.getByLabel("Choose bot", { exact: true });
          assert.equal(await picker.inputValue(), "implementer");
          assert.match(await picker.locator("option:checked").innerText(), /Auto/);
        }
        await page.screenshot({ path: process.env.QM_BOT_SHOTS + "-" + view + width + ".png" });
        assert.ok(await page.locator(".bots").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      }
      await page.setViewportSize({ width: 1366, height: 850 });
    };
    await button("Bots").click();
    const list = page.getByRole("navigation", { name: "Bot library" });
    await list.getByText("Implementer").click();
    await capture("library");
    await button("Edit persona").focus();
    await page.keyboard.press("Enter");
    await eventually("focus the built-in routing description", () => page.locator(".bot-detail input:focus").isVisible());
    await page.getByLabel("Persona", { exact: true }).fill("Prefer tests first.");
    await button("Save changes").click();
    await page.getByText("Prefer tests first.").waitFor();
    assert.equal(await page.locator(".bot-detail h3:focus").textContent(), "Implementer");
    await button("New bot").click();
    await page.getByLabel("Name", { exact: true }).fill("Accessibility reviewer");
    await page.getByLabel("When to use this bot").fill("Audit a form for keyboard and focus issues.");
    await page.getByLabel("Persona", { exact: true }).fill("Trace keyboard navigation. Report each issue with a reproduction and its impact.");
    await capture("create");
    await button("Create bot").click();
    await list.getByText("Accessibility reviewer").waitFor();
    await button("Command center").click();
    await button("Bots").click();
    await list.getByText("Accessibility reviewer").click();
    await page.getByText(/Trace keyboard navigation/).waitFor();
    await button("Start session").click();
    assert.match(await page.getByLabel("Session mode", { exact: true }).inputValue(), /^custom-/);
    assert.equal(fake.requests.length, 0);
    console.log("Native library, editing, creation, navigation and preselected bot passed.");
  } finally { await app.stop(); }
} finally {
  await fake.stop();
  await eventually("release test profile", () => {
    try { box.cleanup(); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error; return false; }
  }, { timeout: 70000, interval: 500 });
}
