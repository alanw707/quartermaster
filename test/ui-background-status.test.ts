import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Served } from "./harness.ts";

test("session status follows background commands across replies until the last exit", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  const browser = await chromium.launch({ channel: "msedge" });
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(core.open);
    const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
    const { id } = await response.json() as { id: string };
    const item = page.locator(`#sidebar [data-session="${id}"]`);
    const status = item.locator(".status");
    const tab = page.locator(`#tabs [data-session="${id}"] .status`);
    await item.getByRole("link").click();
    const command = (id: string) => ({ chunks: [], toolUse: { id, name: "shell", input: {
      command: `while (-not (Test-Path '${id}.txt')) { Start-Sleep -Milliseconds 100 }`, timeout: 1,
    } } });
    fake.script(command("first"), command("second"), { chunks: ["Jobs started."] }, { chunks: ["Still checking."] });
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    for (const [question, answer] of [["Run checks", "Jobs started."], ["Any news?", "Still checking."]] as const) {
      await input.fill(question);
      await input.press("Enter");
      await page.getByText(answer, { exact: true }).waitFor();
      await page.locator(".working-line.last").waitFor();
    }
    const card = page.locator(".activity-card");
    await card.filter({ hasText: "2 active" }).waitFor();
    await status.filter({ hasText: "background · 2 active" }).waitFor();
    expect(await item.getAttribute("class")).toContain("busy");
    await page.goto(core.open);
    await item.getByRole("link").click();
    await card.filter({ hasText: "2 active" }).waitFor();
    expect(await status.textContent()).toBe("background · 2 active");
    expect(await tab.textContent()).toContain("background · 2 active");
    await Bun.write(`${box.work}/first.txt`, "done");
    await card.filter({ hasText: "1 active" }).waitFor();
    await status.filter({ hasText: "background · 1 active" }).waitFor();
    await Bun.write(`${box.work}/second.txt`, "done");
    await card.waitFor({ state: "detached" });
    await status.filter({ hasText: "idle" }).waitFor();
    expect(await tab.textContent()).toContain("idle");
  } finally {
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
