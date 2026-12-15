import type { Page } from "playwright-core";

export async function openSettingsPage(page: Page, destination: "Settings" | "Providers" | "Suggestions") {
  await page.getByRole("button", { name: "App menu" }).click();
  await page.locator("#app-menu").getByRole("link", { name: "Settings" }).click();
  if (destination !== "Settings") {
    await page.getByRole("navigation", { name: "Settings pages" }).getByRole("link", { name: destination }).click();
  }
}
