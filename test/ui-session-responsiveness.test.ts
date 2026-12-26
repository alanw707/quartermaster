import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

import { desktopWindow } from "../scripts/bench-webview.ts";

// Opt in with QM_TEST_WEBVIEW=1 and QM_CLI pointing at the extracted sidecar.
const native = process.env.QM_TEST_WEBVIEW === "1";
for (const tabs of native ? [5, 10] : [2, 10]) test(`Send and Stop with ${tabs} live tabs and a long shell in the first`, async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = native ? await desktopWindow(box, fake.url, false) : await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const browser = native ? undefined : await chromium.launch({ channel: "msedge" });
  const page = "page" in core ? core.page : await browser!.newPage();
  page.setDefaultTimeout(4000);
  const post = (path: string, body: object = {}) => core.api(path, { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify(body) });
  const item = (id: string) => page.locator(`#sidebar [data-session="${id}"]`);
  const field = page.locator("#composer textarea");
  const ids: string[] = [];
  let channels = 0;
  page.on("request", r => { if (new URL(r.url()).pathname === "/api/live/events") channels++; });
  try {
    fake.script(
      { chunks: [], toolUse: { id: "watch", name: "shell", input: {command:"echo watching; Start-Sleep 40", timeout:60} } },
      { chunks: ["Other reply", " never finished"], holdLast: true },
      { chunks: ["Recovered."] },
    );
    if ("open" in core) await page.goto(core.open);
    if (tabs === 10) await page.evaluate(`{
      const original = window.fetch;
      let offlineUntil = 0;
      window.fetch = function(input, init) {
        if (input === '/api/live/events') {
          if (Date.now() < offlineUntil) return Promise.reject(new TypeError('offline'));
          const drop = new AbortController();
          window.dropLiveStream = () => { offlineUntil = Date.now() + 6000; drop.abort(); };
          init = {...init, signal: AbortSignal.any([drop.signal, init.signal])};
        }
        return original.call(window, input, init);
      };
    }`);
    for (let i = 0; i < tabs; i++) {
      const response = await post("/api/sessions", { provider:"anthropic", model:"claude-sonnet-4-5", cwd:box.work, permissionLevel:"yolo", workIn:"folder" });
      expect(response.status).toBe(201);
      ids.push((await response.json() as {id:string}).id);
    }
    for (const id of ids) {
      await item(id).getByRole("link").click();
      await page.locator(`#tabs [data-session="${id}"]`).waitFor({state:"attached"});
      if (id === ids[0]) {
        await field.fill("watch it");
        await field.press("Enter");
        await page.locator("#live .tool pre").filter({ hasText: "watching" }).first().waitFor({timeout:8000});
      }
    }
    expect(channels).toBe(1);
    if (tabs === 10) {
      const restored = new Set<string>();
      page.on("response", r => {
        for (const id of ids) if (r.ok() && r.url().endsWith(`/api/sessions/${id}/events`)) restored.add(id);
      });
      await field.fill("keep this draft");
      const start = Date.now();
      await page.evaluate("window.dropLiveStream()");
      await page.getByText(/Disconnected · Reconnecting/).waitFor();
      await page.getByText("Reconnected", {exact:true}).waitFor({timeout:12500});
      for (let i = 0; i < 40 && restored.size < tabs; i++) await page.waitForTimeout(100);
      expect(restored.size).toBe(tabs);
      console.info(`Ten-tab recovery (6s outage): ${Date.now() - start}ms`);
      expect(await field.inputValue()).toBe("keep this draft");
    } else if (tabs === 2) {
      // Refusing DELETE must recycle the channel, not permanently fail its sibling.
      await page.route("**/api/live/*/*", route => route.fulfill({status:403, json:{error:"Removal refused"}}));
      const restored = page.waitForResponse(r => r.ok() && r.url().endsWith(`/api/sessions/${ids[1]}/events`));
      await page.locator(`#tabs [data-session="${ids[0]}"] .close`).click();
      await restored;
      await page.getByText("Reconnected", {exact:true}).waitFor();
      await item(ids[0]!).getByRole("link").click();
      await page.locator(`#tabs [data-session="${ids[1]}"] button[aria-pressed]`).click();
    }
    await field.fill("independent");
    await field.press("Enter");
    await page.getByText("Other reply", {exact:true}).waitFor();
    await page.locator(".stop-turn").click();
    await item(ids.at(-1)!).locator(".status", {hasText:"idle"}).waitFor();
    await page.locator(".stop-turn").waitFor({state:"detached"});
    await field.fill("send again");
    await field.press("Enter");
    await page.getByText("Recovered.", {exact:true}).waitFor();
    expect(fake.requests).toHaveLength(3);
    expect(await item(ids[0]!).locator(".status").textContent()).toBe("running");
    expect(channels).toBe(tabs === 5 ? 1 : 2);
    await page.locator(`#tabs [data-session="${ids[0]}"] button[aria-pressed]`).click();
    await page.locator(".stop-turn").click();
    await item(ids[0]!).locator(".status", {hasText:"idle"}).waitFor();
    await page.locator(".stop-turn").waitFor({state:"detached"});
    expect(await page.locator("#live").getByText("Recovered.").count()).toBe(0);
  } finally {
    if (ids.length) await post(`/api/sessions/${ids[0]}/interrupt`);
    fake.release();
    await browser?.close(); await core.stop(); await fake.stop(); box.cleanup();
  }
}, 45000);
