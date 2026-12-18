import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserClosed, BrowserCrashed, SessionBrowser, browserProfilesDir, sharedEdges, sweepStaleProfiles } from "../src/browser/session-browser.ts";
import { eventually } from "./harness.ts";

/**
 * A session's own browser (milestone fourteen, ticket 01; ADR-0029): the installed Edge through
 * Playwright, started on first use, one Edge per process with a context of its own per session
 * (nothing shared between sessions, nothing on disk), closed with the last session, and a crash
 * reported, then started again.
 */

let home: string;
let savedHome: string | undefined;
let server: ReturnType<typeof Bun.serve>;
let origin: string;
const opened: SessionBrowser[] = [];

const PAGE = `<!doctype html><title>Fixture</title><p id="said"></p>
<script>
  const stored = localStorage.getItem("mark");
  document.getElementById("said").textContent = "cookie=" + document.cookie + ";stored=" + stored;
  localStorage.setItem("mark", "set");
</script>`;

beforeAll(() => {
  savedHome = process.env.QM_HOME;
  home = mkdtempSync(join(tmpdir(), "qm-session-browser-"));
  process.env.QM_HOME = home;
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/set") return new Response(PAGE, { headers: { "content-type": "text/html", "set-cookie": "mark=one; Path=/" } });
      if (url.pathname === "/page") return new Response(PAGE, { headers: { "content-type": "text/html" } });
      // Answers after 3 s, well past the test's navigation timeout, so no request is left open.
      if (url.pathname === "/slow") return Bun.sleep(3_000).then(() => new Response(PAGE, { headers: { "content-type": "text/html" } }));
      return new Response("not found", { status: 404 });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((browser) => browser.close()));
});

afterAll(() => {
  server.stop(true);
  if (savedHome === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

function session(id: string, options: Partial<ConstructorParameters<typeof SessionBrowser>[0]> = {}) {
  const browser = new SessionBrowser({ sessionId: id, ...options });
  opened.push(browser);
  return browser;
}

// Exercise the patched launcher itself. A helper can still own Edge's diagnostic
// pipes after the browser exits. No browser or global process mock is needed.
test.skipIf(process.platform !== "win32" || !Bun.which("node"))("Edge cleanup is independent of inherited stdout and stderr after exit", async () => {
  const { launchProcess } = require("playwright-core/lib/coreBundle").utils;
  const ready = join(home, "helper-ready");
  const release = join(home, "release-helper");
  const done = join(home, "helper-done");
  const helper = `
    const fs = require("fs");
    fs.writeFileSync(process.env.READY, "ready");
    const end = Date.now() + 4000;
    const check = setInterval(() => {
      if (fs.existsSync(process.env.RELEASE) || Date.now() >= end) {
        fs.writeFileSync(process.env.DONE, "done");
        clearInterval(check);
      }
    }, 20);
  `;
  const owner = `
    const child = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}],
      { stdio: ["ignore", "inherit", "inherit"], windowsHide: true, detached: true });
    child.unref();
    setInterval(() => { if (require("fs").existsSync(process.env.READY)) process.exit(0); }, 20);
    setTimeout(() => process.exit(1), 3000);
  `;
  const closed = Promise.withResolvers<number>();
  await launchProcess({
    command: Bun.which("node"), args: ["-e", owner], stdio: "pipe", tempDirectories: [],
    env: { ...process.env, READY: ready, RELEASE: release, DONE: done },
    log: () => {}, attemptToGracefullyClose: async () => {}, onExit: closed.resolve,
  });
  try {
    expect(await closed.promise).toBe(0);
    expect(existsSync(ready)).toBe(true);
    expect(existsSync(done)).toBe(false);
  } finally {
    await Bun.write(release, "release");
    for (let n = 0; n < 150 && !existsSync(done); n++) await Bun.sleep(20);
  }
  expect(existsSync(done)).toBe(true);
});

const said = async (browser: SessionBrowser) => (await browser.page()).locator("#said").textContent();

/**
 * What a promise rejects with. Not `expect(...).rejects`: Bun waits on that promise in a way that
 * starves Playwright's pipe to Edge on Windows, so a browser launched inside one never starts.
 */
const failure = (promise: Promise<unknown>) => promise.then(() => undefined, (error: unknown) => error);

const profiles = () => (existsSync(browserProfilesDir()) ? readdirSync(browserProfilesDir()) : []);

test("nothing starts until the first use; then it opens a local page in a context of its own, writing no profile folder", async () => {
  const browser = session("lazy");
  expect(browser.started).toBe(false);
  expect(profiles()).toEqual([]);

  const shown = await browser.open(`${origin}/page`);
  expect(shown).toEqual({ url: `${origin}/page`, status: 200, title: "Fixture" });
  expect(browser.started).toBe(true);
  expect(sharedEdges()).toEqual({ headless: 1 });
  expect(profiles()).toEqual([]);
  expect(browser.lastStartMs).toBeGreaterThan(0);
  console.log(`Edge started in ${browser.lastStartMs} ms`);

  // One page: a second use is the same page, and a popup it opens is closed.
  const page = await browser.page();
  expect(await browser.page()).toBe(page);
  const before = page.context().pages().length;
  const popup = page.context().waitForEvent("page");
  await page.evaluate("void window.open('about:blank')");
  await popup;
  await eventually("the popup to be closed", () => page.context().pages().length === before);
  expect(page.context().pages()).toEqual([page]);
});

test("sessions share one Edge, each in its own context: a cookie and localStorage set in one are absent in the other", async () => {
  const first = session("first");
  await first.open(`${origin}/set`);
  expect(await said(first)).toBe("cookie=mark=one;stored=null");
  // The same session keeps them, so the check below means something.
  await first.open(`${origin}/page`);
  expect(await said(first)).toBe("cookie=mark=one;stored=set");

  const second = session("second");
  await second.open(`${origin}/page`);
  expect(await said(second)).toBe("cookie=;stored=null");
  const one = (await first.page()).context();
  const two = (await second.page()).context();
  expect(two).not.toBe(one);
  const edge = one.browser()!;
  expect(two.browser()).toBe(edge);
  expect(edge.contexts()).toHaveLength(2);
  expect(sharedEdges()).toEqual({ headless: 2 });

  // Closing one session leaves the other's page and the shared Edge; closing the last shuts it.
  await first.close();
  expect(edge.isConnected()).toBe(true);
  expect(sharedEdges()).toEqual({ headless: 1 });
  expect(await said(second)).toBe("cookie=;stored=null");
  await second.close();
  expect(edge.isConnected()).toBe(false);
  expect(sharedEdges()).toEqual({});
});

test("closing the only session shuts Edge; it cannot be used after", async () => {
  const browser = session("closing");
  await browser.open(`${origin}/page`);
  const context = (await browser.page()).context();
  const edge = context.browser()!;
  await browser.close();
  expect(browser.started).toBe(false);
  expect(edge.isConnected()).toBe(false);
  expect(sharedEdges()).toEqual({});
  expect(context.pages()).toEqual([]);
  expect(await failure(browser.page())).toBeInstanceOf(BrowserClosed);
  // Closing again, or one never used, is harmless.
  await browser.close();
  await session("never-used").close();
  expect(profiles()).toEqual([]);
});

test("an interrupted check and its final cleanup both wait for the same browser shutdown", async () => {
  const browser = session("interrupted");
  const page = await browser.page();
  // Cancellation starts closing Edge. The check's finally block arrives before Edge exits.
  const interrupted = browser.close();
  try {
    await browser.close();
    expect(page.isClosed()).toBe(true);
    expect(sharedEdges()).toEqual({});
  } finally {
    await interrupted;
  }
});

test("another process sweeping abandoned profiles leaves a running visual check intact", async () => {
  // Visual checks use a disposable browser and have no session running mark.
  const browser = session("check");
  await browser.open(`${origin}/page`);
  const sweep = Bun.spawn([process.execPath, "-e", `
    import { sweepStaleProfiles } from "./src/browser/session-browser.ts";
    await sweepStaleProfiles();
  `], { cwd: join(import.meta.dir, ".."), env: { ...process.env, QM_HOME: home }, stderr: "inherit" });
  expect(await sweep.exited).toBe(0);
  expect(await said(browser)).toContain("cookie=");
  await browser.close();
});

test("the sweep reclaims a dead owner's profile and respects older session marks", async () => {
  const root = join(home, "abandoned");
  const owner = Bun.spawn([process.execPath, "-e", "process.exit(0)"]);
  expect(await owner.exited).toBe(0);
  const stale = join(root, `check-1234abcd.pid${owner.pid}`);
  const legacy = join(root, "running-abcdef12");
  const unrelated = join(root, "profile-not-a-check");
  for (const dir of [stale, legacy, unrelated]) mkdirSync(dir, { recursive: true });
  const file = join(root, `other-abcdef12.pid${owner.pid}`);
  await Bun.write(file, "unrelated");
  expect(await sweepStaleProfiles(root, id => id === "running")).toEqual([stale]);
  expect(existsSync(file)).toBe(true);
  expect(existsSync(stale)).toBe(false);
  expect(existsSync(legacy)).toBe(true);
  expect(existsSync(unrelated)).toBe(true);
});

test("a navigation past its timeout fails", async () => {
  const browser = session("slow", { navigationTimeoutMs: 1500 });
  expect(String(await failure(browser.open(`${origin}/slow`)))).toContain("Timeout 1500ms exceeded");
  // The browser is still there for the next navigation.
  expect((await browser.open(`${origin}/page`)).status).toBe(200);
});

test("a crashed Edge is reported to every session on it, then starts again with nothing kept", async () => {
  const crashes: string[] = [];
  const browser = session("crashing", { onCrash: (message) => crashes.push(message) });
  const otherCrashes: string[] = [];
  const other = session("crashing-too", { onCrash: (message) => otherCrashes.push(message) });
  await browser.open(`${origin}/set`);
  await other.open(`${origin}/page`);

  // Ask this isolated browser directly. A system-wide process scan can stall
  // or race the Windows process list. Verify ownership before simulating a crash.
  const context = (await browser.page()).context();
  const instance = context.browser()!;
  expect(instance.contexts()).toHaveLength(2);
  expect(instance.contexts()).toContain(context);
  const cdp = await instance.newBrowserCDPSession();
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  const hosts = processInfo.filter(p => p.type === "browser");
  expect(hosts).toHaveLength(1);
  const pid = hosts[0]!.id;
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid browser PID");
  process.kill(pid, "SIGKILL");
  await eventually("the browsers to be marked closed", () => !browser.started && !other.started, { timeout: 10_000, interval: 100 });
  expect(crashes).toHaveLength(1);
  expect(crashes[0]).toContain("The browser closed unexpectedly");
  expect(otherCrashes).toHaveLength(1);
  expect(sharedEdges()).toEqual({});

  // Reported to the next call, once.
  expect(await failure(browser.open(`${origin}/page`))).toBeInstanceOf(BrowserCrashed);

  // Then started again: a new Edge and a new context, so the cookie the crashed one had is gone.
  await browser.open(`${origin}/page`);
  expect(browser.started).toBe(true);
  expect((await browser.page()).context().browser()).not.toBe(instance);
  expect(sharedEdges()).toEqual({ headless: 1 });
  expect(await said(browser)).toBe("cookie=;stored=null");
});



// Reproduce the Windows sharing violation directly. A real crash sometimes
// releases every handle before the first removal, even with a busy browser.
test.skipIf(process.platform !== "win32")("a locked Edge file is retried after the helper releases it", async () => {
  const root = join(home, "cleanup-test");
  const dir = join(root, "closed-01234567");
  mkdirSync(dir, { recursive: true });
  const holder = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-Command",
    "$f=[IO.File]::Open($env:QM_LOCK_TEST,'Create','ReadWrite','None'); try { [Console]::WriteLine('ready'); [void][Console]::ReadLine() } finally { $f.Dispose() }"],
    { env: { ...process.env, QM_LOCK_TEST: join(dir, "cache.db") }, stdin: "pipe", stdout: "pipe" });
  try {
    const start = await holder.stdout.getReader().read();
    expect(new TextDecoder().decode(start.value)).toContain("ready");
    const removed = sweepStaleProfiles(root, () => false);
    await Bun.sleep(350);
    expect(existsSync(dir)).toBe(true);
    holder.stdin.end();
    expect(await holder.exited).toBe(0);
    expect(await removed).toEqual([dir]);
    expect(existsSync(dir)).toBe(false);
  } finally {
    if (holder.exitCode === null) holder.kill();
    await holder.exited;
  }
});
