import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { qmHome } from "../paths.ts";
import { buildCommit } from "../version.ts";
import { loadSettings } from "../settings.ts";
import { openInBrowser } from "../browser.ts";
import { openCommand } from "./settings-api.ts";
import { compareVersions, downloadable, installOf, isVersion, latestVersion, npmRegistry, releaseNotes, type Install, type InstallKind } from "../update.ts";
import { liveStatus, type LiveSessions, type LiveStatus } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Self-update for an npm install, the core's side (src/update.ts says how the
 * install is known and how the registry is found):
 *
 *   GET  /api/update             the `UpdateState`
 *   POST /api/update/check       check the registry now → the `UpdateState`
 *   POST /api/update/check-if-stale  check the registry only when the last check started over an hour ago
 *                                (STALE_AFTER_MS) and none is running → the `UpdateState`. The page calls it
 *                                when its window gets focus or is shown again.
 *   POST /api/update/apply       { when?: "idle" | "now" } quit, update and reopen the app →
 *                                202 { outcome: "restarting" | "waiting" }. Refused with 409 and a `reason`:
 *                                "not-npm" (not a global npm install), "none" (no newer version),
 *                                "running" with `running`, the number of sessions with a turn running or a
 *                                question waiting, when `when` is left out, "not-ready" when the registry,
 *                                asked again just before quitting, does not confirm the version (the state's
 *                                `refused` says why), or "cancelled" when cancel came first. "idle" waits
 *                                until no session runs; "now" goes ahead, and they end as `app_closed`, as on
 *                                any quit. Answers once the registry has been asked again.
 *   POST /api/update/cancel      stop waiting, or a restart whose helper has not started → the `UpdateState`
 *   POST /api/update/dismiss     forget a failed update's report → the `UpdateState`
 *   POST /api/update/notes       open the release notes of `latest` in the browser → { opened }
 *   POST /api/update/log         open the last update's npm output (`update.log`) → { opened }; 404 when there is none
 *
 * The state also goes to the session list's stream (`GET /api/sessions/events`)
 * as `{ type: "update", update }`, after its snapshot and on every change.
 *
 * The check runs at launch and every six hours. It also runs when the
 * developer comes back to the window an hour or more after the last one, so
 * an app left open, or a laptop that slept, learns of a release soon. None
 * runs when `updates.check` is false or QM_UPDATE_CHECK is 0. A failed check changes nothing on the page:
 * its only trace is its line in the network log.
 *
 * Before the app quits, whether from Restart or when the last running session
 * ends after "idle", the registry is asked again: the app quits only for the
 * version it is offering, when the registry names it as `latest` and serves all
 * of it right now. An earlier answer is not enough: a failed check keeps it,
 * and hours can pass between "idle" and the restart. When the registry cannot
 * be reached or does not confirm the version, the app stays open, `refused`
 * says why, and the registry is asked again soon.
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
/** How old the last check must be before coming back to the window checks again. */
export const STALE_AFTER_MS = 60 * 60 * 1000;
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
  /** Why the last restart did not go ahead when the registry was asked again; cleared by the next one. */
  refused: null | { version: string; message: string };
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
  /** The restart in flight until its helper starts: the registry asked again, then the helper. It answers why it did not go ahead, or null. */
  private pending: Promise<string | null> | undefined;
  /** Set by cancel while `pending` asks the registry. */
  private cancelled = false;
  /** When the registry was last asked (by `now()`), whether it answered or not. */
  private lastAsked: number | undefined;
  /** The check in flight, so a second one waits for it rather than asking again. */
  private checking: Promise<UpdateState> | undefined;

  constructor(
    private readonly sessions: LiveSessions,
    private readonly env: Record<string, string | undefined> = process.env,
    /** Tells the app to quit (the line on stdout). */
    private readonly quit: () => void = () => process.stdout.write(JSON.stringify({ exit: "update" }) + "\n"),
    /** How soon an unready version is asked about again; tests shorten it. */
    private readonly retryMs: number = RETRY_UNREADY_MS,
    /** The clock for how old the last check is; tests move it. */
    private readonly now: () => number = Date.now,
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
      refused: null,
    };
    const result = readResult();
    // A failure is old news once this is its version or newer: the install was repaired by hand
    // (npm install -g again, as the report says) or a later update went through (0.4.7, 11 December).
    const repaired = result && !result.ok && isVersion(result.version) && isVersion(this.state.current) && compareVersions(this.state.current, result.version) >= 0;
    if (result && !result.ok && !repaired) {
      this.state.failure = { version: result.version, message: result.message ?? "npm install failed", log: logFile() };
    } else if (result) {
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
  check(): Promise<UpdateState> {
    // One at a time: a check asked for while one runs answers as that one does.
    if (!this.checking) this.checking = this.checkNow().finally(() => (this.checking = undefined));
    return this.checking;
  }

  private async checkNow(): Promise<UpdateState> {
    if (this.install.kind !== "npm" || !checksOn(this.env)) return this.get();
    try {
      this.record(await this.ask());
    } catch {
      // Silent: the network log has the call and why it failed.
    }
    return this.get();
  }

  /** Check, when the developer comes back to the window, only if the last check started more than STALE_AFTER_MS ago. */
  checkIfStale(): Promise<UpdateState> {
    if (!this.checking && this.lastAsked !== undefined && this.now() - this.lastAsked <= STALE_AFTER_MS) return Promise.resolve(this.get());
    return this.check();
  }

  /** The registry's `latest` now, and whether npm can install all of it. Throws when the registry cannot be asked. */
  private async ask(): Promise<{ latest: string; ready: boolean }> {
    this.lastAsked = this.now();
    const registry = npmRegistry({ env: this.env, prefix: this.install.prefix });
    const latest = await latestVersion(registry);
    const newer = compareVersions(latest, this.state.current) > 0;
    // Offered only once npm can install all of it; until then, asked again soon rather than in six hours.
    const ready = newer && (await downloadable(registry, latest));
    if (newer && !ready) this.retrySoon(latest);
    return { latest, ready };
  }

  private record({ latest, ready }: { latest: string; ready: boolean }): void {
    this.set({
      latest,
      available: ready,
      notes: releaseNotes(latest),
      checkedAt: new Date().toISOString(),
    });
  }

  /** Sessions with a turn running, or a question waiting for the developer. */
  private busyCount(): number {
    return [...this.running.values()].filter((s) => s.busy || s.status === "waiting").length;
  }

  async apply(when: "idle" | "now" | undefined): Promise<{ outcome: "restarting" | "waiting" }> {
    if (!this.state.canUpdate) throw new ApiError(409, "this copy of Quartermaster was not installed with npm install -g; update it the way it was installed", { reason: "not-npm" });
    // A restart already on its way: this one answers as it does, and starts no second helper.
    if (this.pending) return this.outcome(await this.pending);
    if (this.state.applying?.state === "restarting") return { outcome: "restarting" };
    if (!this.state.available || !this.state.latest) throw new ApiError(409, "there is no newer version to update to", { reason: "none" });
    const running = this.busyCount();
    if (running > 0 && when === undefined) {
      throw new ApiError(409, `${running} ${running === 1 ? "session is" : "sessions are"} running`, { reason: "running", running });
    }
    if (running > 0 && when === "idle") {
      this.set({ applying: { state: "waiting", running } });
      return { outcome: "waiting" };
    }
    return this.outcome(await this.restart());
  }

  private outcome(refused: string | null): { outcome: "restarting" } {
    if (refused === null) return { outcome: "restarting" };
    if (this.cancelled) throw new ApiError(409, "the update was cancelled", { reason: "cancelled" });
    throw new ApiError(409, refused, { reason: "not-ready" });
  }

  cancel(): UpdateState {
    if (this.state.applying?.state === "waiting") this.set({ applying: null });
    else if (this.pending) {
      // The registry is still being asked: the helper has not started, so the app need not quit.
      this.cancelled = true;
      this.set({ applying: null });
    }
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
    if (running === 0) void this.restart();
    else if (running !== this.state.applying.running) this.set({ applying: { state: "waiting", running } });
  }

  /**
   * Ask the registry again, then start the helper; one at a time. Answers why
   * it did not go ahead, or null once the helper is starting. "restarting"
   * shows while the registry is asked: from here on nothing waits for the
   * developer, so the banner's Restart and Cancel give way at once, as they do
   * once the helper runs. A refusal leaves the app open, `refused` saying why.
   */
  private restart(): Promise<string | null> {
    if (!this.pending) {
      this.cancelled = false;
      this.pending = this.confirmThenStart().finally(() => (this.pending = undefined));
    }
    return this.pending;
  }

  private async confirmThenStart(): Promise<string | null> {
    const version = this.state.latest!;
    this.set({ applying: { state: "restarting" }, refused: null });
    const refused = await this.confirm(version);
    // Cancel has already put `applying` back.
    if (this.cancelled) return "the update was cancelled";
    if (refused) {
      console.error(`qm serve: not restarting to update: ${refused}`);
      this.set({ applying: null, refused: { version, message: refused } });
      return refused;
    }
    this.startHelper(version);
    return null;
  }

  /** Whether the registry, asked now, names `version` as `latest` and serves all of it: null if so, else why not. */
  private async confirm(version: string): Promise<string | null> {
    let answer: { latest: string; ready: boolean };
    try {
      answer = await this.ask();
    } catch (error) {
      this.retrySoon(version);
      return `the registry could not be reached to confirm ${version} (${error instanceof Error ? error.message : String(error)})`;
    }
    this.record(answer);
    if (answer.latest !== version) {
      return answer.ready ? `the registry now names ${answer.latest}; restart again to update to it` : `the registry now names ${answer.latest}, which npm cannot install whole yet`;
    }
    if (!answer.ready) return `npm cannot install all of ${version} yet`;
    return null;
  }

  /**
   * Start the helper, and tell the app to quit once it has started. A helper
   * that cannot start (the recorded node gone, say) leaves the app open, with
   * the update reported failed: quitting then would close it for good.
   */
  private startHelper(version: string): void {
    const waitFor = [process.pid];
    const app = Number(this.env.QM_APP_PID);
    if (Number.isInteger(app) && app > 0) waitFor.push(app);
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
  router.post("/api/update/check-if-stale", async () => json(await updates.checkIfStale()));
  router.post("/api/update/apply", async ({ request }) => {
    const body = (await request.json().catch(() => ({}))) as { when?: unknown };
    const when = body?.when;
    if (when !== undefined && when !== "idle" && when !== "now") throw new ApiError(400, 'when is "idle" or "now"');
    return json(await updates.apply(when), 202);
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

