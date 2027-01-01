import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Served } from "./harness.ts";

test("Command center follows real sessions, preserves drafts and Focus, and watches without inference", async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  const box = sandbox();
  const fake = startFakeProvider();
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script({ chunks: ["Build checked."], usage: { input: 100, output: 20 } });
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(core.open);
    const center = async () => {
      await page.getByRole("button", { name: "App menu" }).click();
      await page.getByRole("link", { name: "Command center" }).press("Enter");
    };
    await center();
    await page.getByText("Ready when you are", { exact: true }).waitFor();
    const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work }) });
    expect(response.status).toBe(201);
    await page.getByRole("button", { name: "Continue conversation" }).click();
    const field = page.locator(".cc #field-message");
    await field.fill("Check the build");
    expect(fake.requests.length).toBe(0);
    await field.press("Enter");
    await page.locator(".cc-thread").getByText("Build checked.").waitFor();
    await page.locator(".cc-total", { hasText: "120" }).waitFor();
    await field.fill("Keep my draft");
    for (const width of [1440, 320, 1920]) {
      await page.setViewportSize({ width, height: 880 });
      await field.waitFor();
      expect(await page.locator(".cc").evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
    }
    const focus = page.getByRole("button", { name: "Focus", exact: true });
    await focus.press("Space");
    await page.locator(".cc-agents").waitFor({ state: "hidden" });
    await page.locator(".cc-top").getByText("Sessions").click();
    await center();
    await field.waitFor();
    expect(await field.inputValue()).toBe("Keep my draft");
    expect(await focus.getAttribute("aria-pressed")).toBe("true");
    expect(fake.requests.length).toBe(1);
    // The desktop reopens with its launch URL. The page removes the token on first load.
    await page.goto("about:blank");
    await page.goto(core.open);
    await center();
    expect(await focus.getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator(".cc-total").count()).toBe(0);
    await focus.click();
    await page.locator(".cc-total", { hasText: "120" }).waitFor();
    await page.locator(".cc-feed").getByText("Done", { exact: true }).waitFor();
    expect(fake.requests.length).toBe(1);
    const command = "Write-Output 'Show the actual command in full'";
    fake.script({ chunks: [], toolUse: { id: "ask", name: "shell", input: { command, summary: "Short summary" } } },
      { chunks: ["Permission declined."] });
    await page.getByRole("button", { name: "Continue conversation" }).click();
    await field.fill("Print a message");
    await field.press("Enter");
    const prompt = page.locator(".cc .item.prompt");
    await prompt.waitFor();
    expect(await prompt.textContent()).toContain(command);
    await field.fill("Keep this while I decide");
    await prompt.getByRole("button", { name: "Deny" }).click();
    await page.locator(".cc-thread").getByText("Permission declined.").waitFor();
    expect(await field.inputValue()).toBe("Keep this while I decide");
    expect(await prompt.count()).toBe(0);
    // A second conversation in this project can ask without stealing the draft.
    const other = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work }) });
    const { id } = await other.json() as { id: string };
    fake.script({ chunks: [], toolUse: { id: "another", name: "shell", input: { command: "echo another", summary: "Another check" } } },
      { chunks: ["Skipped."] });
    await core.api("/api/sessions/" + id + "/messages", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Check another task" }) });
    await prompt.getByText("echo another", { exact: false }).first().waitFor();
    expect(await field.inputValue()).toBe("Keep this while I decide");
    await prompt.getByRole("button", { name: "Deny" }).click();
    await prompt.waitFor({ state: "detached" });
    expect(await field.inputValue()).toBe("Keep this while I decide");
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
