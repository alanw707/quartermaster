import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { qmHome } from "../paths.ts";
import { processIsAlive, runningIn } from "../running-mark.ts";
import { originAllowed } from "./origins.ts";

/**
 * A session's own browser (milestone fourteen, ticket 01; ADR-0029): the installed Edge, driven
 * by Playwright, never the developer's own Edge profile, cookies or extensions.
 *
 * - **One Edge per process, a context per session** (arch review #27). The Edge process is shared
 *   by every session in this process that browses with the same `headless` (a chief and its
 *   workers, the sessions of `qm serve`, a visual check), counted by holder: the first start
 *   launches it, the last close shuts it. Each session browses in its own browser context, which
 *   holds its cookies, storage and cache in memory, apart from every other session's and never
 *   on disk, so nothing carries between sessions or leaks from one to another.
 *
 * - **Lazy.** Nothing starts until the first `page()` or `open()`; a session that never browses
 *   never launches Edge, nor even loads Playwright.
 * - **One page.** The session has one tab; every navigation happens in it, and a page the browser
 *   opens on its own (a popup, `target=_blank`) is closed.
 * - **Headless** by default; `headless: false` shows the window.
 * - **A crash is reported, then restartable.** If Edge exits (every session using it is told) or
 *   the page crashes (only its session), the call in flight (or the next one) fails with a
 *   `BrowserCrashed` error saying so, `onCrash` is told, and the call after starts a fresh context,
 *   in a fresh Edge when the old one is gone.
 * - **Closed with the session.** `close()` closes the session's context and lets go of Edge, which
 *   shuts once no other session holds it; the runner calls it from `Session.end`.
 */
export type SessionBrowserOptions = {
  /** The session the browser is for. */
  sessionId: string;
  /** Default true. */
  headless?: boolean;
  /** How long a navigation may take before it fails, in milliseconds. Default 30 000. */
  navigationTimeoutMs?: number;
  /** Where an older qm made profile folders, swept of any it left once per process. Default `<QM_HOME>/browser-profiles`. */
  profileRoot?: string;
  /** Told once per crash, with the message the failing call throws. */
  onCrash?: (message: string) => void;
  /**
   * The origins a page may go to (ticket 02; origins.ts). A navigation anywhere else, by a link, a
   * script or a redirect, is stopped before it leaves, and `onRefused` is told its URL. Unset: anywhere.
   */
  origins?: readonly string[];
  onRefused?: (url: string) => void;
  /** The page's size. Default 1280 by 800. */
  viewport?: { width: number; height: number };
};

/** One message from the page's console, or an error it threw (`type: "pageerror"`). */
export type ConsoleEntry = { type: string; text: string; url?: string };

/** The most console entries kept between two reads. */
const CONSOLE_KEPT = 200;

/** The error a call gets when the browser or its page crashed; the next call starts a new one. */
export class BrowserCrashed extends Error {
  override name = "BrowserCrashed";
}

/** The error a call gets when the browser could not be started (no Edge installed, for one). */
export class BrowserUnavailable extends Error {
  override name = "BrowserUnavailable";
}

/** The error a call gets once the session has ended and its browser was closed. */
export class BrowserClosed extends Error {
  override name = "BrowserClosed";
  constructor() {
    super("The session's browser is closed: the session has ended.");
  }
}

export const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;

/** Where qm before 0.5.15 made sessions' profile folders (`<QM_HOME>/browser-profiles/<session id>-<random>.pid<owner>`), swept of leftovers. */
export function browserProfilesDir(): string {
  return join(qmHome(), "browser-profiles");
}

/** A hold on the shared Edge (`leaseEdge`): the browser, and the way to let go of it. */
type EdgeLease = { browser: Browser; release(): Promise<void> };

/** The Edge processes this process runs, by `headless`, with how many session browsers hold each. */
const edges = new Map<string, { browser: Promise<Browser>; holders: number }>();

/**
 * The Edge shared by every session browser in this process with the same `headless`: the first lease
 * launches it, the last release shuts it. One that crashed or was closed is launched afresh for whoever
 * asks next, while the leases on it let go as their sessions notice.
 */
async function leaseEdge(headless: boolean): Promise<EdgeLease> {
  const key = headless ? "headless" : "headed";
  for (let attempt = 0; ; attempt++) {
    let entry = edges.get(key);
    if (!entry) {
      const fresh = {
        holders: 0,
        browser: (async () => {
          // Imported here, so a session that never browses never loads Playwright.
          const { chromium } = await import("playwright-core");
          return chromium.launch({ channel: "msedge", headless });
        })(),
      };
      fresh.browser.then(
        (browser) => browser.on("disconnected", () => {
          if (edges.get(key) === fresh) edges.delete(key);
        }),
        () => {
          if (edges.get(key) === fresh) edges.delete(key);
        },
      );
      edges.set(key, (entry = fresh));
    }
    const held = entry;
    held.holders++;
    let browser: Browser;
    try {
      browser = await held.browser;
    } catch (error) {
      held.holders--;
      throw error;
    }
    if (!browser.isConnected() && attempt === 0) {
      // Gone since: the next attempt launches another.
      if (edges.get(key) === held) edges.delete(key);
      held.holders--;
      continue;
    }
    let released = false;
    return {
      browser,
      release: async () => {
        if (released) return;
        released = true;
        if (--held.holders > 0) return;
        if (edges.get(key) === held) edges.delete(key);
        await browser.close().catch(() => {});
      },
    };
  }
}

/** How many session browsers hold each running Edge, by `headless` ("headless" or "headed"); for tests and diagnostics. */
export function sharedEdges(): Record<string, number> {
  return Object.fromEntries([...edges].map(([key, entry]) => [key, entry.holders]));
}

type Running = { context: BrowserContext; page: Page; lease: EdgeLease };

export class SessionBrowser {
  private running: Running | undefined;
  private starting: Promise<Running> | undefined;
  /** A crash not yet reported to a caller. */
  private crash: string | undefined;
  private closing: Promise<void> | undefined;
  /** How long the last start took, in milliseconds (launching Edge, or joining a running one, and opening its first page). */
  lastStartMs: number | undefined;
  /** The console since it was last taken. */
  private consoleEntries: ConsoleEntry[] = [];
  private consoleDropped = 0;

  constructor(private readonly options: SessionBrowserOptions) {}

  /** True while this session's browser context is open. */
  get started(): boolean {
    return this.running !== undefined;
  }

  /**
   * The session's one page, starting the browser if it is not running. After a crash, the first
   * call throws `BrowserCrashed` (the crash reported), and the one after starts a new browser.
   */
  async page(): Promise<Page> {
    this.reportCrash();
    if (this.closing) throw new BrowserClosed();
    const running = this.running ?? (await this.start());
    return running.page;
  }

  /** Go to `url` in the session's page. Returns where it ended up, its HTTP status and title. */
  async open(url: string): Promise<{ url: string; status: number | undefined; title: string }> {
    if (this.options.origins && !originAllowed(url, this.options.origins)) {
      this.options.onRefused?.(url);
      throw Error("Origin not approved");
    }
    const page = await this.page();
    try {
      const response = await page.goto(url, { waitUntil: "load" });
      return { url: page.url(), status: response?.status(), title: await page.title() };
    } catch (error) {
      // A navigation that failed because the browser went away says so, rather than Playwright's message.
      this.reportCrash();
      throw error;
    }
  }

  /**
   * The page's console messages and uncaught errors since the last call, oldest first; at most
   * 200 are kept, and `dropped` counts those let go.
   */
  takeConsole(): { entries: ConsoleEntry[]; dropped: number } {
    const taken = { entries: this.consoleEntries, dropped: this.consoleDropped };
    this.consoleEntries = [];
    this.consoleDropped = 0;
    return taken;
  }

  private heard(entry: ConsoleEntry): void {
    this.consoleEntries.push(entry);
    if (this.consoleEntries.length > CONSOLE_KEPT) {
      this.consoleEntries.shift();
      this.consoleDropped++;
    }
  }

  /** Close the session's context and let go of Edge. Safe to call more than once, and before any use. */
  close(): Promise<void> {
    // Abort and the check's finally block can race while Edge is still exiting.
    // Both must wait for the profile cleanup, even after running is cleared.
    return this.closing ??= this.shutdown();
  }

  private async shutdown(): Promise<void> {
    const starting = this.starting;
    if (starting) await starting.catch(() => {});
    const running = this.running;
    this.running = undefined;
    this.crash = undefined;
    if (running) {
      await running.context.close().catch(() => {});
      await running.lease.release();
    }
  }

  private start(): Promise<Running> {
    this.starting ??= this.launch().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async launch(): Promise<Running> {
    const root = this.options.profileRoot ?? browserProfilesDir();
    // Once per process: what an earlier qm left when it stopped without closing its browser.
    if (!swept.has(root)) {
      swept.add(root);
      void sweepStaleProfiles(root);
    }
    const startedMs = performance.now();
    let lease: EdgeLease | undefined;
    let context: BrowserContext;
    try {
      lease = await leaseEdge(this.options.headless ?? true);
      // The session's own context: its cookies, storage and cache, in memory, apart from every other session's.
      context = await lease.browser.newContext({
        acceptDownloads: false,
        serviceWorkers: "block",
        viewport: this.options.viewport ?? { width: 1280, height: 800 },
      });
    } catch (error) {
      await lease?.release();
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      throw new BrowserUnavailable(`The browser could not be started (Microsoft Edge, through Playwright): ${message}`);
    }
    const origins = this.options.origins;
    if (origins) {
      // Every navigation, of any frame, is checked before it leaves (ticket 02).
      await context.route("**/*", (route, request) => {
        const url = request.url();
        if (request.isNavigationRequest() && !originAllowed(url, origins)) {
          this.options.onRefused?.(url);
          return route.abort("blockedbyclient");
        }
        return route.continue();
      });
    }
    context.setDefaultNavigationTimeout(this.options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS);
    const page = await context.newPage();
    // Playwright route handlers see only the first URL of a redirect chain.
    // Edge's document interception checks each hop before the request leaves.
    if (origins) {
      const client = await context.newCDPSession(page);
      client.on("Fetch.requestPaused", ({requestId, request}) => {
        const allowed = originAllowed(request.url, origins);
        if (!allowed) this.options.onRefused?.(request.url);
        const result = allowed ? client.send("Fetch.continueRequest", {requestId})
          : client.send("Fetch.failRequest", {requestId, errorReason: "BlockedByClient"});
        void result.catch(() => {});
      });
      await client.send("Fetch.enable", {patterns:[{resourceType:"Document", requestStage:"Request"}]});
    }
    this.lastStartMs = Math.round(performance.now() - startedMs);
    if (this.closing) {
      // The session ended while Edge was starting.
      await context.close().catch(() => {});
      await lease.release();
      throw new BrowserClosed();
    }
    const running: Running = { context, page, lease };
    this.running = running;
    context.on("close", () => {
      if (this.running === running) this.crashed(running, "The browser closed unexpectedly (it crashed or was ended from outside)");
    });
    page.on("crash", () => {
      if (this.running !== running) return;
      this.crashed(running, "The page crashed");
      void context.close().catch(() => {});
    });
    page.on("console", (message) => {
      const where = message.location();
      this.heard({ type: message.type(), text: message.text(), ...(where.url ? { url: where.url } : {}) });
    });
    page.on("pageerror", (error) => this.heard({ type: "pageerror", text: error.message }));
    context.on("page", (other) => {
      if (other !== page) void other.close().catch(() => {});
    });
    return running;
  }

  private crashed(running: Running, what: string): void {
    this.running = undefined;
    void running.lease.release();
    const message = `${what}; it starts again on the next use, with nothing kept from before.`;
    this.crash = message;
    try {
      this.options.onCrash?.(message);
    } catch {
      // A listener's failure is not the browser's.
    }
  }

  private reportCrash(): void {
    if (this.crash === undefined) return;
    const message = this.crash;
    this.crash = undefined;
    throw new BrowserCrashed(message);
  }
}

const swept = new Set<string>();

/**
 * Remove profiles left by a stopped process. The owner covers standalone visual checks
 * and session shutdown after the running mark disappears. A reused PID conservatively
 * defers removal. Older profiles still use the session mark.
 */
export async function sweepStaleProfiles(root: string = browserProfilesDir(), running: (sessionId: string) => unknown = runningIn): Promise<string[]> {
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  } catch {
    return [];
  }
  const deleted: string[] = [];
  for (const name of names) {
    const match = /^(.+)-[0-9a-f]{8}(?:\.pid([1-9]\d{0,9}))?$/.exec(name);
    if (!match) continue;
    const dir = join(root, name);
    if (match[2] ? processIsAlive(Number(match[2])) : running(match[1]!)) continue;
    await removeProfile(dir);
    if (!existsSync(dir)) deleted.push(dir);
  }
  return deleted;
}

/** Delete a profile folder. Edge's helper processes may hold its files a few seconds after it exits, so retry. */
async function removeProfile(dir: string): Promise<void> {
  // Bun can return immediately on a Windows sharing violation even with
  // maxRetries. Keep this path protected from other sweeps until we finish.
  const deadline = performance.now() + 8000;
  try {
    for (let delay = 50; ; delay = Math.min(delay * 2, 500)) {
      try {
        await rm(dir, { recursive: true, force: true });
      } catch {
        // The next launch also sweeps leftovers if a handle remains locked.
      }
      if (!existsSync(dir) || performance.now() + delay > deadline) return;
      await Bun.sleep(delay);
    }
  } catch {
    // Left for the next sweep.
  }
}

/** The browser tool is for ordinary UI input. Authentication remains with the developer. */
export async function fillPlainText(element: import("playwright-core").Locator, text: string, timeout = 10000) {
  const handle = await element.elementHandle({ timeout });
  try {
    const sensitive = await handle.evaluate(node => node.matches('input[type=password], input[type=file], [autocomplete*=password], [autocomplete=one-time-code], [autocomplete^=cc-]'));
    if (sensitive) throw Error("Credentials, payment fields and file uploads require the developer.");
    await handle.fill(text, { timeout });
  } finally { await handle.dispose(); }
}
