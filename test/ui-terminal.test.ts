import { expect, test } from "bun:test";
import { startFakeProvider } from "./fake-provider.ts";
import { chromium } from "playwright-core";
import { sandbox, serve, type Served } from "./harness.ts";

test("terminal End waits for confirmation, survives rejection and retries independently of model Stop", async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  const box = sandbox();
  const fake = startFakeProvider();
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    core = await serve(box, { QM_NO_BROWSER: "1", QM_ANTHROPIC_BASE_URL: fake.url });
    const response = await core.api("/api/sessions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" }),
    });
    expect(response.status).toBe(201);
    const { id } = await response.json() as { id: string };
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const modelStops: string[] = [];
    page.on("request", req => { if (/\/interrupt$/.test(req.url())) modelStops.push(req.url()); });
    await page.goto(core.open);
    await page.locator(`#sidebar [data-session="${id}"]`).click();
    fake.script({ chunks: ["Working ", "on it."], holdLast: true });
    const composer = page.locator("#composer textarea");
    await composer.fill("Keep working");
    await composer.press("Enter");
    await page.locator(".stop-turn").waitFor();
    await page.evaluate(() => {
      const host = globalThis as any;
      host.calls = [];
      host.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        async invoke(command: string, { action, data, id }: any) {
          if (command !== "terminal") return;
          host.calls.push({ action, data, id });
          if (action === "stop") return new Promise((resolve, reject) => {
            host.finish = (error?: string) => error ? reject(error) : resolve(undefined);
          });
        },
      };
    });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const send = async (text: string) => {
      await page.locator(".terminal-surface textarea").focus();
      await page.keyboard.type(text);
      await page.keyboard.press("Enter");
      await page.waitForFunction(input => (globalThis as any).calls.filter((c: any) => c.action === "write")
        .map((c: any) => c.data).join("").endsWith(input + "\r"), text);
    };
    await button("Tools panel").click();
    await button("Terminal").click();
    await button("Start terminal").click();
    await button("End terminal").click();
    await button("End").evaluate(el => { (el as any).click(); (el as any).click(); });
    await page.locator(".shell-status", { hasText: "Stopping" }).waitFor();
    expect(await button("End terminal").isDisabled()).toBe(true);
    expect(await button("Start terminal").count()).toBe(0);
    await button("Close tools").click();
    await page.locator("#drawer-toggle .shell-dot").waitFor();
    await page.evaluate(() => (globalThis as any).finish("Access denied"));
    await button("Tools panel").click();
    await page.getByText(/Could not end terminal.*Access denied/).waitFor();
    expect(await page.locator(".shell-status").textContent()).toBe("Running");
    await send("echo still-running");
    await button("Retry ending terminal").click();
    await page.waitForFunction(() => (globalThis as any).calls.filter((c: any) => c.action === "stop").length === 2);
    await page.evaluate(() => (globalThis as any).finish());
    await button("Start terminal").click();
    await send("echo after-retry");
    const lifecycle = await page.evaluate(() => (globalThis as any).calls
      .filter((c: any) => ["start", "stop"].includes(c.action)).map((c: any) => [c.action, c.id]));
    expect(lifecycle).toEqual([["start", id], ["stop", id], ["stop", id], ["start", id]]);
    expect(modelStops).toEqual([]);
    expect(await page.locator(".stop-turn").isEnabled()).toBe(true);
  } finally {
    fake.release();
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30_000);
