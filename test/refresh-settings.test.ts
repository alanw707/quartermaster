import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Served } from "./harness.ts";
import { openSettingsPage } from "./settings-navigation.ts";

test("Settings refresh removes disabled commands and model listings from open chats without sending drafts", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  const browser = await chromium.launch({ channel: "msedge" });
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    await Bun.write(`${box.home}/skills/to-remove/SKILL.md`, "---\nname: to-remove\ndescription: Remove this skill\n---\nBody");
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(core.open);
    const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }) });
    const { id } = await response.json() as { id: string };
    const link = page.locator(`#sidebar [data-session="${id}"]`).getByRole("link");
    await link.click();
    const input = page.locator("#composer textarea");
    await input.fill("keep my draft");
    const second = await browser.newPage();
    second.setDefaultTimeout(6000);
    await second.goto(core.open);
    await second.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    await second.locator("#composer textarea").fill("/");
    const otherMenu = second.getByRole("listbox", { name: "Commands" });
    await otherMenu.getByText("/to-remove", { exact: true }).waitFor();
    const commands = async () => (await core!.json(`/api/sessions/${id}/commands`)).commands.map((c: any) => c.name);
    expect(await commands()).toContain("to-remove");
    await openSettingsPage(page, "Settings");
    await page.locator(".settings-sections").getByRole("button", { name: "Skills", exact: true }).click();
    // The page has read its settings before the file is written over: a half-written one is an error it stays on.
    const refresh = page.getByRole("button", { name: "Refresh skills" });
    await refresh.waitFor({ timeout: 20_000 });
    await Bun.write(`${box.home}/config.json`, JSON.stringify({ skills: { off: ["to-remove"] } }));
    await Bun.write(`${box.home}/skills/manual-only/SKILL.md`, "---\nname: manual-only\ndescription: A manual command\ndisable-model-invocation: true\n---\nBody");
    await refresh.click();
    await page.locator('[aria-label="Skill to-remove"][aria-checked="false"]').waitFor();
    await link.click();
    await input.waitFor();
    expect(await commands()).not.toContain("to-remove");
    await otherMenu.getByText("/manual-only", { exact: true }).waitFor();
    expect(await otherMenu.getByText("/to-remove", { exact: true }).count()).toBe(0);
    expect(await input.inputValue()).toBe("keep my draft");
    expect(fake.requests).toHaveLength(0);
    await input.fill("/");
    const menu = page.getByRole("listbox", { name: "Commands" });
    await menu.getByText("/manual-only", { exact: true }).waitFor();
    expect(await menu.locator(".choice").allTextContents()).not.toContain("/to-remove");
    fake.script({ chunks: ["Done refreshing."] });
    await input.fill("hello");
    await input.press("Enter");
    await page.getByText("Done refreshing.", { exact: true }).waitFor();
    const sent = JSON.stringify(fake.requests[0]!.json.system);
    expect(sent).not.toContain("to-remove");
    expect(sent).not.toContain("manual-only");
  } finally {
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
