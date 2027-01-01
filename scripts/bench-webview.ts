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

// Hosted Windows can run the native app without exposing its DevTools endpoint.
// Require a live WebView connection to the bundled sidecar before driving the
// same UI through Edge. Only accept the exact child of our disposable app.
async function nativePort(pid: number, exe: string): Promise<number> {
  const probe = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-Command", `
    $ErrorActionPreference = 'Stop'
    $deadline = (Get-Date).AddSeconds(60)
    do {
      $app = Get-Process -Id ${pid}
      $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}"
      $core = $children | Where-Object { $_.Name -eq 'qm.exe' -and $_.ExecutablePath -eq $env:QM_TEST_CORE }
      if ($core) {
        $connections = Get-NetTCPConnection -OwningProcess $core.ProcessId -LocalAddress 127.0.0.1 -ErrorAction SilentlyContinue
        foreach ($tcp in $connections | Where-Object State -eq Established) {
          $peer = Get-NetTCPConnection -LocalPort $tcp.RemotePort -RemotePort $tcp.LocalPort -State Established -ErrorAction SilentlyContinue
          if ($peer -and (Get-Process -Id $peer.OwningProcess -ErrorAction SilentlyContinue).Name -eq 'msedgewebview2') {
            Write-Output $tcp.LocalPort
            exit 0
          }
        }
      }
      Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    throw "Native UI did not connect. Children: $($children.Name -join ', ')"
  `], { env: { ...process.env, QM_TEST_CORE: exe }, windowsHide: true, stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([probe.exited, new Response(probe.stdout).text(), new Response(probe.stderr).text()]);
  const port = Number(out.trim());
  assert.ok(code === 0 && Number.isInteger(port) && port > 0 && port <= 65535, "Native startup failed: " + err);
  return port;
}

export async function desktopWindow(box: Sandbox, provider: string, system: boolean, endpoints: Record<string, string> = {}, reuseProfile = false, settings: object = { updates: { check: false } }, view: "sessions" | "center" = "sessions") {
  assert.ok(process.platform === "win32" && process.env.QM_CLI, "Point QM_CLI at the extracted qm.exe on Windows");
  const exe = join(dirname(resolve(process.env.QM_CLI)), "quartermaster.exe");
  const software = process.env.QM_TEST_DISABLE_GPU === "1";
  const hosted = process.env.QM_NATIVE_LOOPBACK === "1";
  const port = debugPort();
  const profile = join(box.home, reuseProfile ? "test-webview-warm" : "test-webview-" + port);
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify(settings));
  const token = crypto.randomUUID();
  const app = Bun.spawn([exe, ...(system ? ["--system-graphics"] : [])], {
    cwd: box.work, windowsHide: true, stdin: "ignore", stdout: "ignore", stderr: "ignore",
    env: {
      ...process.env, ...endpoints, QM_SERVE_TOKEN: token, QM_HOME: box.home, QM_AGENTS_HOME: box.agents, QM_ANTHROPIC_BASE_URL: provider,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: hosted ? "" : "--remote-debugging-port=" + port + " --remote-debugging-address=127.0.0.1" + (software ? " --disable-gpu" : ""),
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
    if (hosted) {
      const local = await nativePort(app.pid, resolve(process.env.QM_CLI));
      console.log("Native WebView2 connected to the packaged core in", Date.now() - started, "ms");
      browser = await chromium.launch({ channel: "msedge", headless: true });
      const client = await browser.newPage();
      await client.goto("http://127.0.0.1:" + local + "/#token=" + token);
    }
    const endpoint = "http://127.0.0.1:" + port;
    let stage = "waiting for the WebView2 debugging endpoint";
    let last = "";
    while (!browser && Date.now() - started < 60000 && app.exitCode === null) {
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
    if (!hosted) console.log("WebView2 connected in", Date.now() - started, "ms");
    const context = browser.contexts()[0]!;
    const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 10000 });
    // Present, not shown: a small or zoomed window opens with the list folded away.
    await page.locator("#sidebar").waitFor({ state: "attached" });
    // The loopback client has no Tauri bridge and starts in Sessions.
    if (!hosted && view === "sessions") await page.locator(".cc-top").getByRole("button", { name: "Sessions" }).click();
    if (hosted && view === "center") {
      await page.getByRole("button", { name: "App menu" }).click();
      await page.getByRole("link", { name: "Command center" }).click();
    }
    if (view === "center") await page.locator(".cc-top").waitFor();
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
    const graphics = { mode: software ? "external-software" : system ? "system" : "smooth", graphite: status?.skia_graphite,
      raster: status?.rasterization, compositing: status?.gpu_compositing };
    return { page, api, pid: app.pid, edge: browser.version(), graphics, stop };
  } catch (error) {
    await stop().catch(cleanup => console.warn("Desktop cleanup failed", cleanup));
    throw error;
  }
}
