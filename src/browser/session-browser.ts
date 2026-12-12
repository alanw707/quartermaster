import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { qmHome } from "../paths.ts";

/**
 * A session's own browser (milestone fourteen, ticket 01; ADR-0028): the installed Edge, driven
 * by Playwright, in a profile folder made for this session alone, so it never sees the
 * developer's own Edge profile, cookies or extensions.
 *
 * - **Lazy.** Nothing starts until the first `page()` or `open()`; a session that never browses
 *   never launches Edge, nor even loads Playwright.
 * - **One page.** The session has one tab; every navigation happens in it, and a page the browser
 *   opens on its own (a popup, `target=_blank`) is closed.
 * - **Headless** by default; `headless: false` shows the window.
 * - **A crash is reported, then restartable.** If Edge exits or the page crashes, the call in
 *   flight (or the next one) fails with a `BrowserCrashed` error saying so, `onCrash` is told, and
 *   the call after starts a fresh Edge in a fresh profile.
 * - **Closed with the session.** `close()` shuts Edge and deletes the profile folder; the runner
 *   calls it from `Session.end`.
 */
export type SessionBrowserOptions = {
  /** Names the profile folder, so a leftover one says whose it was. */
  sessionId: string;
  /** Default true. */
  headless?: boolean;
  /** How long a navigation may take before it fails, in milliseconds. Default 30 000. */
  navigationTimeoutMs?: number;
  /** Where profile folders are made. Default `<QM_HOME>/browser-profiles`. */
  profileRoot?: string;
  /** Told once per crash, with the message the failing call throws. */
  onCrash?: (message: string) => void;
};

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

/** Where sessions' profile folders are made: `<QM_HOME>/browser-profiles/<session id>-<random>`. */
export function browserProfilesDir(): string {
  return join(qmHome(), "browser-profiles");
}

type Running = { context: BrowserContext; page: Page; profileDir: string };

export class SessionBrowser {
  private running: Running | undefined;
  private starting: Promise<Running> | undefined;
  /** A crash not yet reported to a caller. */
  private crash: string | undefined;
  private closed = false;
  /** Profile folders being deleted (a crashed Edge's helpers may hold their files a few seconds). */
  private removing = new Set<Promise<void>>();
  /** How long the last start took, in milliseconds (launching Edge and its first page). */
  lastStartMs: number | undefined;

  constructor(private readonly options: SessionBrowserOptions) {}

  /** True while an Edge is running for this session. */
  get started(): boolean {
    return this.running !== undefined;
  }

  /** The running browser's profile folder, if it is running. */
  get profileDir(): string | undefined {
    return this.running?.profileDir;
  }

  /**
   * The session's one page, starting the browser if it is not running. After a crash, the first
   * call throws `BrowserCrashed` (the crash reported), and the one after starts a new browser.
   */
  async page(): Promise<Page> {
    this.reportCrash();
    if (this.closed) throw new BrowserClosed();
    const running = this.running ?? (await this.start());
    return running.page;
  }

  /** Go to `url` in the session's page. Returns where it ended up, its HTTP status and title. */
  async open(url: string): Promise<{ url: string; status: number | undefined; title: string }> {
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

  /** Shut the browser and delete its profile folder. Safe to call more than once, and before any use. */
  async close(): Promise<void> {
    this.closed = true;
    const starting = this.starting;
    if (starting) await starting.catch(() => {});
    const running = this.running;
    this.running = undefined;
    this.crash = undefined;
    if (running) {
      await running.context.close().catch(() => {});
      this.remove(running.profileDir);
    }
    // Every profile folder this session made is gone once this returns, a crashed one's included.
    await Promise.all(this.removing);
  }

  private start(): Promise<Running> {
    this.starting ??= this.launch().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async launch(): Promise<Running> {
    const root = this.options.profileRoot ?? browserProfilesDir();
    const profileDir = join(root, `${safeName(this.options.sessionId)}-${randomBytes(4).toString("hex")}`);
    mkdirSync(profileDir, { recursive: true });
    const startedMs = performance.now();
    let context: BrowserContext;
    try {
      // Imported here, so a session that never browses never loads Playwright.
      const { chromium } = await import("playwright-core");
      context = await chromium.launchPersistentContext(profileDir, {
        channel: "msedge",
        headless: this.options.headless ?? true,
        acceptDownloads: false,
      });
    } catch (error) {
      await removeProfile(profileDir);
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      throw new BrowserUnavailable(`The browser could not be started (Microsoft Edge, through Playwright): ${message}`);
    }
    context.setDefaultNavigationTimeout(this.options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS);
    const page = context.pages()[0] ?? (await context.newPage());
    this.lastStartMs = Math.round(performance.now() - startedMs);
    if (this.closed) {
      // The session ended while Edge was starting.
      await context.close().catch(() => {});
      await removeProfile(profileDir);
      throw new BrowserClosed();
    }
    const running: Running = { context, page, profileDir };
    this.running = running;
    context.on("close", () => {
      if (this.running === running) this.crashed(running, "The browser closed unexpectedly (it crashed or was ended from outside)");
    });
    page.on("crash", () => {
      if (this.running !== running) return;
      this.crashed(running, "The page crashed");
      void context.close().catch(() => {});
    });
    context.on("page", (other) => {
      if (other !== page) void other.close().catch(() => {});
    });
    return running;
  }

  private crashed(running: Running, what: string): void {
    this.running = undefined;
    this.remove(running.profileDir);
    const message = `${what}; it starts again on the next use, in a new profile.`;
    this.crash = message;
    try {
      this.options.onCrash?.(message);
    } catch {
      // A listener's failure is not the browser's.
    }
  }

  private remove(dir: string): void {
    const removing = removeProfile(dir).finally(() => this.removing.delete(removing));
    this.removing.add(removing);
  }

  private reportCrash(): void {
    if (this.crash === undefined) return;
    const message = this.crash;
    this.crash = undefined;
    throw new BrowserCrashed(message);
  }
}

const safeName = (text: string) => text.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64) || "session";

/** Delete a profile folder. Edge's helper processes may hold its files a few seconds after it exits, so retry. */
async function removeProfile(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  } catch {
    // Left behind: under QM_HOME, named for its session, and never read again.
  }
}
