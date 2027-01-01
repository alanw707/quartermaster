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
  // Output under the command as it runs: what this waits for.
  await Bun.write(box.home + "/config.json", JSON.stringify({ desktop: { autoCollapseOutput: false } }));
  const core = native ? await desktopWindow(box, fake.url, false) : await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_BACKGROUND_AFTER_MS: "60000" });
  const browser = native ? undefined : await chromium.launch({ channel: "msedge" });
  const page = "page" in core ? core.page : await browser!.newPage();
  page.setDefaultTimeout(4000);
  const post = (path: string, body: object = {}) => core.api(path, { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify(body) });
  const item = (id: string) => page.locator(`#sidebar [data-session="${id}"]`);
  const field = page.locator("#composer textarea");
  const ids: string[] = [];
  const outage = tabs === 10 || native;
  let channels = 0;
  page.on("request", r => { if (new URL(r.url()).pathname === "/api/live/events") channels++; });
  try {
    fake.script(
      { chunks: [], toolUse: { id: "watch", name: "shell", input: {command:"echo watching; Start-Sleep 40", timeout:60} } },
      { chunks: ["Other reply", " never finished"], holdLast: true },
      { chunks: ["Recovered."] },
      { chunks: ["Steering now", " held"], holdLast: true },
      { chunks: ["Redirection received."] },
    );
    if ("open" in core) await page.goto(core.open);
    if (outage) await page.evaluate(`{
      const original = window.fetch;
      let offlineUntil = 0;
      window.fetch = function(input, init) {
        if (input === '/api/live/events') {
          if (Date.now() < offlineUntil) return Promise.reject(new TypeError('offline'));
          const drop = new AbortController();
          window.dropLiveStream = () => { offlineUntil = Date.now() + 2500; drop.abort(); };
          init = {...init, signal: AbortSignal.any([drop.signal, init.signal])};
        }
        if (typeof input === 'string' && input.endsWith('/queue')) {
          const sent = original.call(window, input, init);
          window.dropLiveStream();
          return sent;
        }
        return original.call(window, input, init);
      };
    }`);
    for (let i = 0; i < tabs; i++) {
      const response = await post("/api/sessions", { provider:"anthropic", model:"claude-sonnet-4-5", cwd:box.work, permissionLevel:"yolo", workIn:"folder" });
      expect(response.status).toBe(201);
      ids.push((await response.json() as {id:string}).id);
    }
    if (tabs > 3) await page.locator("#sidebar .project-more").click();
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
    if (outage) {
      const restored = new Set<string>();
      page.on("response", r => {
        for (const id of ids) if (r.ok() && r.url().endsWith(`/api/sessions/${id}/events`)) restored.add(id);
      });
      await field.fill("unsent during recovery");
      const started = performance.now();
      await page.evaluate("window.dropLiveStream()");
      for (let i = 0; i < 110 && restored.size < tabs; i++) await page.waitForTimeout(100);
      expect(restored.size).toBe(tabs);
      expect(await field.inputValue()).toBe("unsent during recovery");
      expect(fake.requests).toHaveLength(1);
      console.log(JSON.stringify({ tabs, outageMs: 2500, restoredMs: Math.round(performance.now() - started) }));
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
    expect(channels).toBe(outage ? 2 : 1);
    if (outage) {
      await field.fill("begin the next task");
      await field.press("Enter");
      await page.getByText("Steering now", { exact: true }).waitFor();
      const started = performance.now();
      await field.fill("redirect precisely once");
      await field.press("Control+Enter");
      await field.fill("separate unsent draft");
      await page.getByText("Redirection received.", { exact: true }).waitFor({ timeout: 12000 });
      console.log(JSON.stringify({ tabs, midSteerRecoveryMs: Math.round(performance.now() - started) }));
      expect(await field.inputValue()).toBe("separate unsent draft");
      expect(channels).toBe(3);
      expect(fake.requests).toHaveLength(5);
      const messages = JSON.stringify(fake.requests[4]!.json.messages);
      expect(messages.split("redirect precisely once")).toHaveLength(2);
      expect(messages).not.toContain("separate unsent draft");
    }
    await page.locator(`#tabs [data-session="${ids[0]}"] button[aria-pressed]`).click();
    await page.locator(".stop-turn").click();
    await item(ids[0]!).locator(".status", {hasText:"idle"}).waitFor();
    await page.locator(".stop-turn").waitFor({state:"detached"});
    expect(await page.locator("#live").getByText("Recovered.").count()).toBe(0);
    expect(await page.locator("#live").getByText("Redirection received.").count()).toBe(0);
    expect(await field.inputValue()).toBe("");
  } finally {
    if (ids.length) await post(`/api/sessions/${ids[0]}/interrupt`);
    fake.release();
    await browser?.close(); await core.stop(); await fake.stop(); box.cleanup();
  }
}, 45000);
