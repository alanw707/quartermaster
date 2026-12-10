import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { qmHome } from "../paths.ts";
import { buildCommit } from "../version.ts";
import { loadSettings } from "../settings.ts";
import { openInBrowser } from "../browser.ts";
import { openCommand } from "./settings-api.ts";
import { compareVersions, downloadable, installOf, latestVersion, npmRegistry, releaseNotes, type Install, type InstallKind } from "../update.ts";
import { liveStatus, type LiveSessions, type LiveStatus } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Self-update for an npm install, the core's side (src/update.ts says how the
 * install is known and how the registry is found):
 *
 *   GET  /api/update             the `UpdateState`
 *   POST /api/update/check       check the registry now → the `UpdateState`
 *   POST /api/update/apply       { when?: "idle" | "now" } quit, update and reopen the app →
 *                                202 { outcome: "restarting" | "waiting" }. Refused with 409 and a `reason`:
 *                                "not-npm" (not a global npm install), "none" (no newer version), or
 *                                "running" with `running`, the number of sessions with a turn running or a
 *                                question waiting, when `when` is left out. "idle" waits until none has;
 *                                "now" goes ahead, and they end as `app_closed`, as on any quit.
 *   POST /api/update/cancel      stop waiting → the `UpdateState`
 *   POST /api/update/dismiss     forget a failed update's report → the `UpdateState`
 *   POST /api/update/notes       open the release notes of `latest` in the browser → { opened }
 *   POST /api/update/log         open the last update's npm output (`update.log`) → { opened }; 404 when there is none
 *
 * The state also goes to the session list's stream (`GET /api/sessions/events`)
 * as `{ type: "update", update }`, after its snapshot and on every change.
 *
 * The check runs at launch and every six hours, unless `updates.check` is
 * false or QM_UPDATE_CHECK is 0. A failed check changes nothing on the page:
 * its only trace is its line in the network log.
 *
 * Applying it: Windows will not replace a running exe, so a detached helper
 * (`update.js` in the launcher's `bin`, run by the launcher's node) waits for
 * this core and the app (QM_APP_PID) to exit, runs `npm install -g`, and
 * reopens the app. The core then prints `{"exit":"update"}` on stdout, which
 * tells the app to quit the normal way: it closes the core's stdin, and the
 * core ends its sessions as `app_closed`. The helper writes how it went to
 * `<home>/update.json` (and npm's output to `update.log`); a failure is shown
 * at the next launch.
 */

export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** How soon to ask again when the newest version is named but its tarballs are not served yet. */
export const RETRY_UNREADY_MS = 10 * 60 * 1000;
/** How many times one such version is asked about again (about an hour), before waiting for the six-hour check or a newer version. */
export const MAX_UNREADY_RETRIES = 6;

export type UpdateState = {
  install: InstallKind;
  /** The version running, shown at the foot of the sidebar. */
  current: string;
  /** The commit it was built from (`qm --version`'s). */
  commit: string;
  /** The registry's `latest`, once a check has answered. */
  latest: string | null;
  available: boolean;
  /** The release notes for `latest`. */
  notes: string | null;
  /** When a check last answered (ISO time); null before. */
  checkedAt: string | null;
  /** Whether this install can update itself (a global npm install). */
  canUpdate: boolean;
  /** Set while waiting for running sessions, or once restarting. */
  applying: null | { state: "waiting"; running: number } | { state: "restarting" };
  /** The last update that failed, until dismissed. */
  failure: null | { version: string; message: string; log: string };
};

type UpdateListener = (state: UpdateState) => void;

/** How the helper's result file reads. */
type Result = { version: string; ok: boolean; message?: string };

function resultFile(): string {
  return join(qmHome(), "update.json");
}

function logFile(): string {
  return join(qmHome(), "update.log");
}

function readResult(): Result | undefined {
  try {
    const parsed = JSON.parse(readFileSync(resultFile(), "utf8"));
    return typeof parsed?.version === "string" && typeof parsed?.ok === "boolean" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function checksOn(env: Record<string, string | undefined>): boolean {
  if (env.QM_UPDATE_CHECK === "0") return false;
  try {
    return loadSettings().settings.updates.check;
  } catch {
    // A broken config file is reported where settings are used; the check keeps its default.
    return true;
  }
}

/** What the update helper is told: everything it needs, so it reads no config. */
export function helperArgs(install: Install, version: string, waitFor: number[]): string[] {
  return [
    join(install.launcher!, "update.js"),
    "--version",
    version,
    "--prefix",
    install.prefix!,
    "--launcher",
    install.launcher!,
    "--wait",
    waitFor.join(","),
    "--result",
    resultFile(),
    "--log",
    logFile(),
  ];
}

export class Updates {
  private readonly install: Install;
  private state: UpdateState;
  private readonly listeners = new Set<UpdateListener>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** The version named but not yet served whole, and how many retries it has had. */
  private unready: { version: string; retries: number } | undefined;
  /** Each running session's status, followed from `LiveSessions.watch`. */
  private readonly running = new Map<string, LiveStatus>();
  private stopWatching = () => {};

  constructor(
    private readonly sessions: LiveSessions,
    private readonly env: Record<string, string | undefined> = process.env,
    /** Tells the app to quit (the line on stdout). */
    private readonly quit: () => void = () => process.stdout.write(JSON.stringify({ exit: "update" }) + "\n"),
    /** How soon an unready version is asked about again; tests shorten it. */
    private readonly retryMs: number = RETRY_UNREADY_MS,
  ) {
    this.install = installOf(env);
    const canUpdate = this.install.kind === "npm" && !!this.install.prefix && !!this.install.launcher && !!this.install.node;
    this.state = {
      install: this.install.kind,
      current: this.install.version,
      commit: buildCommit(),
      latest: null,
      available: false,
      notes: null,
      checkedAt: null,
      canUpdate,
      applying: null,
      failure: null,
    };
    const result = readResult();
    if (result && !result.ok) {
      this.state.failure = { version: result.version, message: result.message ?? "npm install failed", log: logFile() };
    } else if (result?.ok) {
      rmSync(resultFile(), { force: true });
    }
    this.stopWatching = sessions.watch((change) => {
      if (change.type === "ended") this.running.delete(change.live.id);
      else this.running.set(change.live.id, change.type === "status" ? { status: change.status, busy: change.busy } : liveStatus(change.live));
      this.onSessionsChanged();
    });
  }

  /** Check at launch and every six hours, for an install that can update. */
  start(): void {
    if (this.install.kind !== "npm") return;
    void this.check();
    this.timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
    this.timer.unref?.();
  }

  /**
   * One more check in a few minutes, for a version the registry names but
   * cannot serve whole yet; at most MAX_UNREADY_RETRIES times for one version,
   * so a release whose tarball never comes is not asked about all day.
   */
  private retrySoon(version: string): void {
    if (this.retry) return;
    if (this.unready?.version !== version) this.unready = { version, retries: 0 };
    if (this.unready.retries >= MAX_UNREADY_RETRIES) {
      if (this.unready.retries === MAX_UNREADY_RETRIES) {
        console.error(`qm serve: ${version} is still not downloadable after ${MAX_UNREADY_RETRIES} retries; asking only at the six-hour checks until a newer version is named`);
        this.unready.retries++;
      }
      return;
    }
    this.unready.retries++;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.check();
    }, this.retryMs);
    this.retry.unref?.();
  }

  stop(): void {
    clearTimeout(this.retry);
    clearInterval(this.timer);
    this.stopWatching();
  }

  get(): UpdateState {
    return structuredClone(this.state);
  }

  watch(listener: UpdateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(change: Partial<UpdateState>): void {
    this.state = { ...this.state, ...change };
    const state = this.get();
    for (const listener of this.listeners) listener(state);
  }

  /** Ask the registry. A failure changes nothing; the network log has its line. */
  async check(): Promise<UpdateState> {
    if (this.install.kind !== "npm" || !checksOn(this.env)) return this.get();
    try {
      const registry = npmRegistry({ env: this.env, prefix: this.install.prefix });
      const latest = await latestVersion(registry);
      const newer = compareVersions(latest, this.state.current) > 0;
      // Offered only once npm can install all of it; until then, asked again soon rather than in six hours.
      const ready = newer && (await downloadable(registry, latest));
      if (newer && !ready) this.retrySoon(latest);
      this.set({
        latest,
        available: ready,
        notes: releaseNotes(latest),
        checkedAt: new Date().toISOString(),
      });
    } catch {
      // Silent: the network log has the call and why it failed.
    }
    return this.get();
  }

  /** Sessions with a turn running, or a question waiting for the developer. */
  private busyCount(): number {
    return [...this.running.values()].filter((s) => s.busy || s.status === "waiting").length;
  }

  apply(when: "idle" | "now" | undefined): { outcome: "restarting" | "waiting" } {
    if (!this.state.canUpdate) throw new ApiError(409, "this copy of Quartermaster was not installed with npm install -g; update it the way it was installed", { reason: "not-npm" });
    if (!this.state.available || !this.state.latest) throw new ApiError(409, "there is no newer version to update to", { reason: "none" });
    if (this.state.applying?.state === "restarting") return { outcome: "restarting" };
    const running = this.busyCount();
    if (running > 0 && when === undefined) {
      throw new ApiError(409, `${running} ${running === 1 ? "session is" : "sessions are"} running`, { reason: "running", running });
    }
    if (running > 0 && when === "idle") {
      this.set({ applying: { state: "waiting", running } });
      return { outcome: "waiting" };
    }
    this.restart();
    return { outcome: "restarting" };
  }

  cancel(): UpdateState {
    if (this.state.applying?.state === "waiting") this.set({ applying: null });
    return this.get();
  }

  dismiss(): UpdateState {
    rmSync(resultFile(), { force: true });
    this.set({ failure: null });
    return this.get();
  }

  private onSessionsChanged(): void {
    if (this.state.applying?.state !== "waiting") return;
    const running = this.busyCount();
    if (running === 0) this.restart();
    else if (running !== this.state.applying.running) this.set({ applying: { state: "waiting", running } });
  }

  /**
   * Start the helper, and tell the app to quit once it has started. A helper
   * that cannot start (the recorded node gone, say) leaves the app open, with
   * the update reported failed: quitting then would close it for good.
   */
  private restart(): void {
    const version = this.state.latest!;
    const waitFor = [process.pid];
    const app = Number(this.env.QM_APP_PID);
    if (Number.isInteger(app) && app > 0) waitFor.push(app);
    this.set({ applying: { state: "restarting" } });
    const failed = (message: string) => {
      console.error(`qm serve: the update helper did not start: ${message}`);
      this.set({ applying: null, failure: { version, message: `the update helper did not start (${message})`, log: logFile() } });
    };
    let helper: ReturnType<typeof spawn>;
    try {
      helper = spawn(this.install.node!, helperArgs(this.install, version, waitFor), {
        cwd: tmpdir(),
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: this.env as NodeJS.ProcessEnv,
      });
    } catch (error) {
      failed(error instanceof Error ? error.message : String(error));
      return;
    }
    helper.once("spawn", () => this.quit());
    helper.once("error", (error) => failed(error.message));
    helper.unref();
  }
}

export function addUpdateRoutes(router: Router, updates: Updates): void {
  router.get("/api/update", () => json(updates.get()));
  router.post("/api/update/check", async () => json(await updates.check()));
  router.post("/api/update/apply", async ({ request }) => {
    const body = (await request.json().catch(() => ({}))) as { when?: unknown };
    const when = body?.when;
    if (when !== undefined && when !== "idle" && when !== "now") throw new ApiError(400, 'when is "idle" or "now"');
    return json(updates.apply(when), 202);
  });
  router.post("/api/update/cancel", () => json(updates.cancel()));
  router.post("/api/update/dismiss", () => json(updates.dismiss()));
  router.post("/api/update/notes", () => {
    const { notes } = updates.get();
    if (!notes) throw new ApiError(404, "no newer version is known yet");
    return json({ opened: openInBrowser(notes) });
  });
  router.post("/api/update/log", () => {
    if (!existsSync(logFile())) throw new ApiError(404, "no update has run yet");
    Bun.spawn(openCommand(logFile()), { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    return json({ opened: true });
  });
}

