import { expect, test } from "bun:test";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { openSettingsPage } from "./settings-navigation.ts";

test("a pending provider save locks the old model list; None works with an empty list", async () => {
  const box = sandbox();
  const config = join(box.home, "config.json");
  await Bun.write(config, JSON.stringify({ provider: "anthropic", model: "existing" }));
  const core = await serve(box);
  const browser = await chromium.launch({ channel: "msedge" });
  const gate = Promise.withResolvers<void>();
  try {
    const page = await browser.newPage();
    await page.route("**/api/providers/*/models", route => route.fulfill({ json: {
      models: route.request().url().includes("/anthropic/") ? [{ id: "old", name: "Old" }] : [],
    } }));
    await page.route("**/api/config", async route => {
      if (route.request().method() === "POST") await gate.promise;
      await route.continue();
    });
    await page.goto(core.open);
    await openSettingsPage(page, "Settings");
    const model = page.getByRole("combobox", { name: "Default model", exact: true });
    await model.focus();
    await model.locator('option[value="old"]').waitFor({ state: "attached" });
    await page.getByRole("combobox", { name: "Default provider", exact: true }).selectOption({ label: "copilot" });
    expect(await model.isDisabled()).toBe(true);
    gate.resolve();
    await page.locator('[data-key="provider"] [role=status]').waitFor();
    await model.focus();
    await page.getByText("No models available", { exact: true }).waitFor();
    expect(await model.locator('option[value="old"]').count()).toBe(0);
    await model.selectOption("");
    await page.locator('[data-key="model"]').getByText("Saved", { exact: true }).waitFor();
    expect(await Bun.file(config).json()).toMatchObject({ provider: "copilot", model: null });
  } finally {
    gate.resolve();
    await browser.close();
    await core.stop();
    box.cleanup();
  }
}, 30000);
