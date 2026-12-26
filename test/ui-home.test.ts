import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { openSettingsPage } from "./settings-navigation.ts";
import { addOldChat, OLD_CHAT } from "./old-chat.ts";

test("a first message whose session cannot be opened at once waits in that session's composer", async () => {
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
    await page.getByLabel("Provider", { exact: true }).selectOption("anthropic");
    await page.getByLabel("Model", { exact: true }).selectOption("claude-sonnet-4-5");
    let failed = 0;
    await page.route(/\/api\/sessions\/[\w-]+$/, route => failed++ ? route.continue() : route.abort());
    const input = page.getByLabel("What would you like to work on?");
    await input.fill("do not lose me");
    await page.locator("button:enabled", { hasText: /^Send$/ }).click();
    const message = page.locator("#field-message");
    await message.waitFor();
    expect(failed).toBeGreaterThan(1);
    expect(await message.inputValue()).toBe("do not lose me");
    expect(fake.requests).toHaveLength(0);
    await page.getByRole("link", { name: "New session" }).click();
    expect(await input.inputValue()).toBe("");
  } finally {
    await browser.close(); await core.stop(); await fake.stop(); box.cleanup();
  }
}, 30_000);

test("a new session starts in the default folder with its first message; an old chat still opens and links to project work", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  addOldChat(box);
  let core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(core.open);
    await page.getByRole("link", { name: "New session" }).click();
    const folder = page.getByLabel("Project folder", { exact: true });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await folder.waitFor();
    expect(await folder.inputValue()).toBe(box.projects);
    await page.locator("#work-place", { hasText: "This folder does not exist yet" }).waitFor();
    expect(await button("Chat only").count()).toBe(0);
    const input = page.getByLabel("What would you like to work on?");
    await page.getByLabel("Provider", { exact: true }).selectOption("anthropic");
    await page.getByLabel("Model", { exact: true }).selectOption("claude-sonnet-4-5");
    await input.fill("first question");
    fake.script({ chunks: ["Working on it."] });
    await button("Send").waitFor();
    await input.press("Enter");
    await page.getByText("Working on it.", { exact: true }).waitFor();
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]!.json.tools.length).toBeGreaterThan(0);
    await button("Session menu").waitFor();
    // The message was sent, not kept: the next new session starts empty.
    await page.getByRole("link", { name: "New session" }).click();
    expect(await input.inputValue()).toBe("");

    await page.locator(`#sidebar [data-session="${OLD_CHAT}"]`).getByRole("link").click();
    await page.getByText("Let's plan.", { exact: true }).waitFor();
    await button("Continue this session").click();
    await page.setViewportSize({width:320,height:640});
    const toggle = button("Drafts");
    await toggle.focus();
    await toggle.press("Enter");
    await button("Save draft locally").waitFor();
    for (const control of [toggle, page.getByRole("region", { name: "Saved draft" })]) {
      const rect = await control.boundingBox();
      expect(rect!.x).toBeGreaterThanOrEqual(0);
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(320);
    }
    await toggle.press("Enter");
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    await page.setViewportSize({width:1280,height:800});
    await button("Session menu").click();
    expect(await button("Hand off").count()).toBe(0);
    await button("Start project work").click();
    await folder.fill(box.work);
    await button("Start").click();
    await button("Session menu").waitFor();
    const record = box.records().find(r => r[0]?.cwd === box.work)!;
    expect(record.some(e => e.type === "chat_link")).toBe(true);
    expect(JSON.stringify(record)).not.toContain("private idea");
    const source = record.find(e => e.type === "chat_link")!.source;
    await button("Session menu").click();
    const link = page.getByRole("link", { name: "Open source chat" });
    expect(await link.getAttribute("data-session-link")).toBe(String(source));
    await link.click();
    await page.getByText("Let's plan.", { exact: true }).waitFor();
    expect(fake.requests).toHaveLength(1);
    await openSettingsPage(page, "Settings");
    const search = page.getByRole("searchbox", {name: "Search settings"});
    await search.fill("refresh skills");
    await button("Open Skills").click();
    await page.locator("#refresh-skills:focus").waitFor();
    await search.fill("memory search");
    await search.press("Enter");
    await button("Open Memory").click();
    await page.locator("#memory-search:focus").waitFor();
    await search.fill("mcp refresh");
    await search.press("Enter");
    await button("Open MCP").waitFor();
    await search.fill("sk-ant-test-0000-not-a-real-key");
    expect(await page.getByRole("group", {name:"Matching sections"}).count()).toBe(0);
    await search.fill("provider login");
    await button("Open Providers").waitFor();
    await search.fill("permission rules");
    await button("Open Permissions").click();
    await page.locator('.settings-pages [aria-pressed=true]', { hasText: "Permissions" }).waitFor();
    await search.fill("memory integrity");
    await search.press("Enter");
    await page.locator('#settings-table tr[data-key="memory.integrity"]').waitFor();
    expect(await search.inputValue()).toBe("memory integrity");
    await page.goto("about:blank");
    await core.stop();
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    await page.goto(core.open);
    await page.locator(`#sidebar [data-session="${record[0]!.sessionId}"]`).getByRole("link").click();
    await page.locator(".past-head .head-details summary").click();
    expect(await link.getAttribute("data-session-link")).toBe(String(source));
    await link.click();
    await page.getByText("Let's plan.", {exact:true}).waitFor();
    expect(fake.requests).toHaveLength(1);
  } finally { await browser.close(); await core.stop(); await fake.stop(); box.cleanup(); }
}, 35000);

test("a new session's form appears with the message box ready, so text typed next lands where it was put", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(core.open);
    await page.getByRole("link", { name: "New session" }).waitFor();
    // Where the focus is in the same step the form is added, before anyone could reach another field.
    await page.evaluate(`{
      new MutationObserver((_, seen) => {
        if (!document.querySelector("#new-session-form")) return;
        seen.disconnect();
        document.body.dataset.focused = document.activeElement.name ?? "";
      }).observe(document.body, { childList: true, subtree: true });
    }`);
    await page.getByRole("link", { name: "New session" }).click();
    await page.locator("#new-session-form").waitFor();
    expect(await page.locator("body").getAttribute("data-focused")).toBe("firstMessage");
  } finally {
    await browser.close(); await core.stop(); await fake.stop(); box.cleanup();
  }
}, 30_000);
