/**
 * Start the extracted app against the same test home as its CLI. The
 * WebView2 debugging port is local to this test with a disposable profile.
 */
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium, type Browser } from "playwright-core";
import type { Sandbox, Served } from "../test/harness.ts";

export async function desktopWindow(box: Sandbox, provider: string, system: boolean, endpoints: Record<string, string> = {}) {
  assert.ok(process.platform === "win32" && process.env.QM_CLI, "Point QM_CLI at the extracted qm.exe on Windows");
  const exe = join(dirname(resolve(process.env.QM_CLI)), "quartermaster.exe");
  const profile = join(box.home, "test-webview");
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ updates: { check: false } }));
  const token = crypto.randomUUID();
  const app = Bun.spawn([exe, ...(system ? ["--system-graphics"] : [])], {
    cwd: box.work, windowsHide: true, stdin: "ignore", stdout: "ignore", stderr: "ignore",
    env: {
      ...process.env, ...endpoints, QM_SERVE_TOKEN: token, QM_HOME: box.home, QM_AGENTS_HOME: box.agents, QM_ANTHROPIC_BASE_URL: provider,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0 --remote-debugging-address=127.0.0.1",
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
    for (let i = 0; i < 100 && app.exitCode === null; i++) {
      const file = readdirSync(profile, { recursive: true, encoding: "utf8" }).find(name => name.endsWith("DevToolsActivePort"));
      if (file) {
        const port = Number(readFileSync(join(profile, file), "utf8").split("\n")[0]);
        if (Number.isInteger(port) && port > 0 && port <= 65535) {
          browser = await chromium.connectOverCDP("http://127.0.0.1:" + port, { timeout: 1500 }).catch(() => undefined);
          if (browser) break;
        }
      }
      await Bun.sleep(150);
    }
    assert.ok(browser, "Could not reach the disposable WebView2 window");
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
    await stop();
    throw error;
  }
}
