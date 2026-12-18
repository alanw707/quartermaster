import { expect, test } from "bun:test";
import { chromium, type Page } from "playwright-core";
import { sandbox, serve, type Served } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

async function fixture(check: (page: Page, open: () => Promise<void>) => Promise<void>) {
  const box = sandbox(), fake = startFakeProvider();
  const browser = await chromium.launch({ channel: "msedge" });
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    let loaded = false;
    await check(page, async () => {
      if (!loaded) { await page.goto(core!.open); loaded = true; }

      const response = await core!.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }) });
      const { id } = await response.json() as { id: string };
      await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
      await page.locator("#composer textarea").waitFor();
    });
    expect(fake.requests).toHaveLength(0);
  } finally { await browser.close(); await core?.stop(); await fake.stop(); box.cleanup(); }
}

test("a delayed rejected terminal stop retains the shell and retry waits for confirmation", () => fixture(async (page, open) => {
  await page.addInitScript(() => {
    const w = globalThis as any;
    w.stops = 0; w.writes = [];
    w.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: async (cmd: string, args: any) => {
      if (cmd !== "terminal") return;
      if (args.action === "stop") {
        w.stops++;
        await new Promise<void>(resolve => { w.confirmExit = resolve; });
        if (w.stops === 1) throw Error("Stop rejected");
      }
      if (args.action === "write") w.writes.push(args.data);
    } };
  });
  await open();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Tools panel").click(); await button("Terminal").click(); await button("Start terminal").click();
  for (const attempt of [1, 2]) {
    await button("End terminal").click(); await button("End").click();
    await page.locator(".shell-status", { hasText: "Stopping" }).waitFor();
    expect(await button("End terminal").count()).toBe(0);
    await page.waitForFunction(n => (globalThis as any).stops === n, attempt);
    await page.evaluate(() => (globalThis as any).confirmExit());
    if (attempt === 1) {
      await page.getByText(/Stop rejected.*Retry End terminal/).waitFor();
      await page.locator(".shell-status", { hasText: "Running" }).waitFor();
    }
  }
  await button("Start terminal").click();
  await page.locator(".terminal-surface textarea").focus();
  await page.keyboard.type("echo ok");
  await page.waitForFunction(() => (globalThis as any).writes.join("").includes("echo ok"));
}), 30000);

test("a transient subscription failure reports recovery and preserves a draft", () => fixture(async (page, open) => {
  let tries = 0;
  await page.route("**/api/sessions/*/events", route => ++tries <= 2
    ? route.fulfill({ status: 503, json: { error: "Offline" } }) : route.continue());
  await open();
  await page.locator("#composer textarea").fill("keep draft");
  await page.getByText(/Reconnecting… .*Attempt/).first().waitFor();
  await page.getByText(/Reconnected. Activity refreshed/).first().waitFor();
  expect(tries).toBe(3);
  expect(await page.locator("#composer textarea").inputValue()).toBe("keep draft");
}), 30000);

test("permanent subscription refusal is visible and is not retried", () => fixture(async (page, open) => {
  let tries = 0;
  await page.route("**/api/sessions/*/events", route => {
    tries++;
    return route.fulfill({ status: 403, json: { error: "Refused by core" } });
  });
  await open();
  await page.getByText(/Live updates stopped/).first().waitFor();
  await page.waitForTimeout(800);
  expect(tries).toBe(1);
}), 30000);

test("a failed unsubscribe renews the remaining tab without losing its draft", () => fixture(async (page, open) => {
  let failures = 0;
  await page.route("**/api/live/*/*", route => {
    if (route.request().method() !== "DELETE") return route.continue();
    failures++;
    return route.fulfill({ status: 503, json: { error: "Dropped unsubscribe" } });
  });
  await open();
  await open();
  const field = page.locator("#composer textarea");
  await field.fill("second tab draft");
  await page.locator('#tabs [data-session]:has(button[aria-pressed="false"]) button.close').first().click();
  await page.getByText(/Reconnected. Activity refreshed/).first().waitFor();
  expect(failures).toBe(1);
  expect(await field.inputValue()).toBe("second tab draft");
}), 30000);
