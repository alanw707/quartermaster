import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { openSettingsPage } from "./settings-navigation.ts";

test("switch modes without losing the folder or draft; send once and promote explicitly", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(core.open);
    await page.getByRole("link", { name: "New session" }).click();
    const folder = page.getByLabel("Project folder", { exact: true });
    await folder.fill(box.work);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Chat only").click();
    const input = page.getByLabel("Chat message");
    await input.fill("private idea");
    await button("Project").click();
    expect(await folder.inputValue()).toBe(box.work);
    await button("Chat only").click();
    expect(await input.inputValue()).toBe("private idea");
    fake.script({ chunks: ["Let's plan."] });
    await input.press("Enter");
    await page.getByText("Let's plan.", { exact: true }).waitFor();
    expect(fake.requests).toHaveLength(1);
    expect(await button("Hand off").count()).toBe(0);
    await button("Start project work").click();
    await folder.fill(box.work);
    await button("Start").click();
    await button("Hand off").waitFor();
    const record = box.records().find(r => r[0]?.cwd === box.work)!;
    expect(record.some(e => e.type === "chat_link")).toBe(true);
    expect(JSON.stringify(record)).not.toContain("private idea");
    await openSettingsPage(page, "Settings");
    const search = page.getByRole("searchbox", {name: "Search settings"});
    await search.fill("provider login");
    await button("Open Providers").waitFor();
    await search.fill("permission rules");
    await button("Open Permissions").click();
    await page.locator('#settings [aria-pressed=true]', { hasText: "Permissions" }).waitFor();
  } finally { await browser.close(); await core.stop(); await fake.stop(); box.cleanup(); }
}, 35000);
