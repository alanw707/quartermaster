import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Served } from "./harness.ts";

test("Command center keeps the draft and earlier conversation during a live handoff", async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  const box = sandbox(), fake = startFakeProvider(60);
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    for (const args of [["init", "-q", "-b", "main"], ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base"]])
      expect(Bun.spawnSync(["git", "-C", box.work, ...args]).exitCode).toBe(0);
    fake.script(
      { chunks: [], toolUse: { id: "pass", name: "delegate", input: { jobs: [{ agent: "editor", access: "write", brief: "Check status" }] } } },
      { chunks: ["Checking"], holdLast: true, toolUse: { id: "write", name: "write", input: { path: "status.txt", content: "done" } } },
      { chunks: ["I can respond now."] },
      { chunks: ["Finished checking."] },
      { chunks: ["Status received."] },
    );
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(9000);
    await page.goto(core.open);
    await page.getByRole("button", { name: "App menu" }).click();
    await page.getByRole("link", { name: "Command center" }).press("Enter");
    await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work, mode: "lead" }) });
    await page.getByRole("button", { name: "Continue conversation" }).click();
    const field = page.locator(".cc #field-message");
    await field.fill("Look up status");
    await field.press("Enter");
    const transfer = page.getByRole("button", { name: "Hand off now" });
    await transfer.waitFor();
    await field.fill("What's running?");
    await page.getByRole("button", { name: "Show here" }).click();
    const answer = page.getByRole("region", { name: "Local answer" });
    await answer.getByText("Running now").waitFor();
    expect(await answer.getByRole("button").count()).toBeGreaterThan(1);
    expect(fake.requests.length).toBe(2);
    await answer.getByRole("button", { name: "Dismiss local answer" }).click();
    await field.fill("Can you respond now?");
    await transfer.click();
    await page.locator(".cc-thread .conversation-history").getByText("Look up status").waitFor();
    expect(await field.inputValue()).toBe("Can you respond now?");
    expect(fake.requests).toHaveLength(2);
    await field.press("Enter");
    await page.locator(".cc-thread").getByText("I can respond now.").waitFor();
    await field.fill("Keep this draft");
    fake.release();
    const prompt = page.locator(".cc .item.prompt");
    await prompt.getByRole("button", { name: "Deny" }).click();
    await prompt.waitFor({ state: "detached" });
    expect(await field.inputValue()).toBe("Keep this draft");
    await page.locator(".cc-thread").getByText("Status received.").waitFor();
    expect(fake.requests).toHaveLength(5);
  } finally {
    fake.release();
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);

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
    await field.fill("How many tokens did I use today?");
    await field.press("Enter");
    const answer = page.getByRole("region", { name: "Local answer" });
    await answer.getByText(/120 tokens from recorded turns/).waitFor();
    expect(fake.requests.length).toBe(1);
    await answer.getByRole("button", { name: "Dismiss local answer" }).click();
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
    fake.script({ chunks: [], toolUse: { id: "another", name: "shell", input: { command: "echo another", summary: "Another check" } } });
    await core.api("/api/sessions/" + id + "/messages", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Check another task" }) });
    await prompt.getByText("echo another", { exact: false }).first().waitFor();
    expect(await field.inputValue()).toBe("Keep this while I decide");
    const third = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work }) });
    const thirdId = (await third.json() as { id: string }).id;
    fake.script({ chunks: [], toolUse: { id: "third", name: "shell", input: { command: "echo third", summary: "Third check" } } },
      { chunks: ["Skipped third."] }, { chunks: ["Skipped second."] });
    await core.api("/api/sessions/" + thirdId + "/messages", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Third job" }) });
    await page.locator(".cc-core").getByText(/2 need you/).waitFor();
    expect(await prompt.count()).toBe(1);
    await page.locator(".cc-attention").getByRole("button", { name: /Third job/ }).click();
    await prompt.getByText("echo third", { exact: false }).first().waitFor();
    expect(await field.inputValue()).toBe("Keep this while I decide");
    expect(await prompt.count()).toBe(1);
    await prompt.getByRole("button", { name: "Deny" }).click();
    await prompt.getByText("echo another", { exact: false }).first().waitFor();
    await page.locator(".cc-thread").getByText("Third job · Denied").waitFor();
    expect(await field.inputValue()).toBe("Keep this while I decide");
    await prompt.getByRole("button", { name: "Deny" }).click();
    await prompt.waitFor({ state: "detached" });
    expect(await field.inputValue()).toBe("Keep this while I decide");
    fake.script({ chunks: [], status: 400, errorMessage: "Example request rejected" });
    await field.fill("Check my fixtures");
    await field.press("Enter");
    const failure = page.locator(".cc-failure").last();
    await failure.getByText(/Example request rejected/).waitFor();
    const requests = fake.requests.length;
    await failure.getByRole("button", { name: "Edit request" }).click();
    expect(await field.inputValue()).toBe("Check my fixtures");
    expect(fake.requests.length).toBe(requests);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
