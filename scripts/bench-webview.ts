/**
 * Start the extracted app against the same test home as its CLI. The
 * WebView2 debugging port is local to this test with a disposable profile.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium, type Browser } from "playwright-core";
import type { Sandbox, Served } from "../test/harness.ts";

// Ask Windows for a free loopback port. Some WebView2 environments never
// write DevToolsActivePort under the requested profile directory.
function debugPort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = listener.port;
  listener.stop(true);
  return port;
}

export async function desktopWindow(box: Sandbox, provider: string, system: boolean, endpoints: Record<string, string> = {}) {
  assert.ok(process.platform === "win32" && process.env.QM_CLI, "Point QM_CLI at the extracted qm.exe on Windows");
  const exe = join(dirname(resolve(process.env.QM_CLI)), "quartermaster.exe");
  const port = debugPort();
  const profile = join(box.home, "test-webview-" + port);
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ updates: { check: false } }));
  const token = crypto.randomUUID();
  const app = Bun.spawn([exe, ...(system ? ["--system-graphics"] : [])], {
    cwd: box.work, windowsHide: true, stdin: "ignore", stdout: "ignore", stderr: "ignore",
    env: {
      ...process.env, ...endpoints, QM_SERVE_TOKEN: token, QM_HOME: box.home, QM_AGENTS_HOME: box.agents, QM_ANTHROPIC_BASE_URL: provider,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1",
    },
  });
  let browser: Browser | undefined;
  const stop = async () => {
    try {
      if (app.exitCode === null) {
        const close = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-Command",
          "$p = Get-Process -Id " + app.pid + "; if ($p.Path -eq $env:QM_TEST_APP) { [void]$p.CloseMainWindow() }"],
        { env: { ...process.env, QM_TEST_APP: exe }, windowsHide: true, stdout: "ignore", stderr: "ignore" });
        await close.exited;
        await Promise.race([app.exited, Bun.sleep(10000)]);
        if (app.exitCode === null) {
          app.kill();
          await app.exited;
          throw Error("The test window failed to shut down cleanly.");
        }
      }
    } finally {
      await browser?.close().catch(() => {});
    }
  };
  try {
    const started = Date.now();
    const endpoint = "http://127.0.0.1:" + port;
    let stage = "waiting for the WebView2 debugging endpoint";
    let last = "";
    while (Date.now() - started < 60000 && app.exitCode === null) {
      try {
        const response = await fetch(endpoint + "/json/version", { redirect: "error", signal: AbortSignal.timeout(1500) });
        if (!response.ok) throw Error("HTTP " + response.status);
        await response.json();
        stage = "connecting Playwright to WebView2";
        browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 });
        break;
      } catch (error) {
        last = String(error).split("\n")[0]!.slice(0, 200);
      }
      await Promise.race([Bun.sleep(250), app.exited]);
    }
    if (!browser) {
      const state = app.exitCode === null ? "app still running" : "app exited " + app.exitCode;
      throw Error(`WebView2 startup failed while ${stage} (${Date.now() - started}ms, ${state}, port ${port}). ${last}`);
    }
    console.log("WebView2 connected in", Date.now() - started, "ms");
    const context = browser.contexts()[0]!;
    const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 10000 });
    await page.locator("#sidebar").waitFor();
    const origin = new URL(page.url()).origin;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const api: Served["api"] = (path, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("authorization", "Bearer " + token);
      return fetch(origin + path, { ...init, headers, redirect: "error" });
    };
    const cdp = await browser.newBrowserCDPSession();
    const { gpu } = await cdp.send("SystemInfo.getInfo");
    await cdp.detach();
    const status = gpu.featureStatus as Record<string, string> | undefined;
    const graphics = { mode: system ? "system" : "smooth", graphite: status?.skia_graphite,
      raster: status?.rasterization, compositing: status?.gpu_compositing };
    return { page, api, edge: browser.version(), graphics, stop };
  } catch (error) {
    await stop().catch(cleanup => console.warn("Desktop cleanup failed", cleanup));
    throw error;
  }
}
