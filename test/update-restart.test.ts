import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { startFakeRegistry, type FakeRegistry } from "./fake-registry.ts";
import { MAX_UNREADY_RETRIES, STALE_AFTER_MS, Updates } from "../src/serve/update-api.ts";
import type { LiveSessions } from "../src/serve/live-sessions.ts";

/**
 * Self-update, the ways it could go quietly wrong: a helper that cannot start
 * (the app must not quit, and the banner says why), a version whose platform
 * tarball is never served (asked again a few times, not forever), and a restart
 * on an old answer from the registry (asked again just before quitting).
 */

let box: Sandbox;
let registry: FakeRegistry;
let core: Served | undefined;
let prefix: string;
const home = process.env.QM_HOME;

beforeEach(() => {
  box = sandbox();
  registry = startFakeRegistry({ latest: "0.3.0" });
  prefix = join(box.home, "..", "npm-prefix");
  mkdirSync(prefix, { recursive: true });
});

afterEach(async () => {
  await core?.stop();
  core = undefined;
  await registry.stop();
  if (home === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = home;
  box.cleanup();
});

function npmEnv(extra: Record<string, string> = {}): Record<string, string> {
  const userconfig = join(box.home, "..", "user.npmrc");
  writeFileSync(userconfig, "");
  return {
    QM_INSTALL: "npm",
    QM_INSTALL_VERSION: "0.2.0",
    QM_INSTALL_PREFIX: prefix,
    NPM_CONFIG_USERCONFIG: userconfig,
    npm_config_registry: registry.url,
    ...extra,
  };
}

/**
 * How long a test watches for something that must not happen (a quit, one more
 * ask), once the state it waited for says nothing more is on its way: several
 * of the 20 ms retry intervals these updaters use.
 */
const QUIET_MS = 100;

/** Wait until `ready` is true, for up to five seconds. */
const waitFor = (ready: () => Promise<boolean> | boolean) => eventually(ready.toString(), ready, { timeout: 5_000, interval: 50 });

test("a helper that cannot start does not quit the app: the update is reported failed, and nothing is left restarting", async () => {
  const launcher = join(box.home, "..", "launcher-bin");
  mkdirSync(launcher, { recursive: true });
  writeFileSync(join(launcher, "update.js"), "");
  // The node the launcher recorded is gone.
  core = await serve(box, npmEnv({ QM_INSTALL_LAUNCHER: launcher, QM_INSTALL_NODE: join(box.home, "..", "no-such-node.exe") }));
  const lines: string[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of core!.child.stdout as unknown as AsyncIterable<Uint8Array>) lines.push(...decoder.decode(chunk).split("\n"));
  })();
  await waitFor(async () => (await core!.json("/api/update")).available);

  const response = await core.api("/api/update/apply", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  expect(response.status).toBe(202);
  await waitFor(async () => (await core!.json("/api/update")).failure !== null);
  const state = await core.json("/api/update");
  expect(state.applying).toBeNull();
  expect(state.failure).toMatchObject({ version: "0.3.0" });
  expect(state.failure.message).toContain("did not start");
  await Bun.sleep(QUIET_MS);
  expect(lines).not.toContain(JSON.stringify({ exit: "update" }));
});

test("a version whose platform tarball never comes is asked about a few times, then not again until a newer one is named", async () => {
  process.env.QM_HOME = box.home;
  registry.platformTarballMissing = true;
  const sessions = { watch: () => () => {} } as unknown as LiveSessions;
  const updates = new Updates(sessions, npmEnv(), () => {}, 20);
  // One HEAD of the platform tarball per check.
  const platform = `quartermaster-${process.platform}-${process.arch}/`;
  const asked = () => registry.requests.filter((r) => r.method === "HEAD" && decodeURIComponent(r.path).includes(platform)).length;
  try {
    // The launch check, then one retry each time until the cap.
    updates.start();
    await waitFor(() => asked() >= 1 + MAX_UNREADY_RETRIES);
    await Bun.sleep(QUIET_MS);
    expect(asked()).toBe(1 + MAX_UNREADY_RETRIES);
    expect(updates.get()).toMatchObject({ latest: "0.3.0", available: false });

    // A newer version starts the count again.
    registry.latest = "0.4.0";
    const before = asked();
    await updates.check();
    await waitFor(() => asked() >= before + 2);
  } finally {
    updates.stop();
  }
});

// ------------------------------------------------- the registry asked again before quitting

/**
 * An updater as `qm serve` builds one, against the fake registry, with a helper
 * that starts (bun runs an empty update.js) and a quit that is only counted, and
 * sessions the test starts and ends itself.
 */
function updater(retryMs = 20) {
  process.env.QM_HOME = box.home;
  const launcher = join(box.home, "..", "launcher-bin");
  mkdirSync(launcher, { recursive: true });
  writeFileSync(join(launcher, "update.js"), "");
  let listener: ((change: unknown) => void) | undefined;
  const sessions = {
    watch: (l: (change: unknown) => void) => {
      listener = l;
      return () => {};
    },
  } as unknown as LiveSessions;
  const quits: number[] = [];
  const updates = new Updates(sessions, npmEnv({ QM_INSTALL_LAUNCHER: launcher, QM_INSTALL_NODE: process.execPath }), () => quits.push(Date.now()), retryMs);
  return {
    updates,
    quits,
    busy: (id: string) => listener!({ type: "status", live: { id }, status: "running", busy: true }),
    background: (count: number) => listener!({ type: "status", live: { id: "s1" }, status: "running", busy: false, background: count }),
    end: (id: string) => listener!({ type: "ended", live: { id }, reason: "closed" }),
  };
}

/** `apply` as the route calls it: its answer, or the error it was refused with. */
async function tryApply(updates: Updates, when?: "idle" | "now"): Promise<any> {
  try {
    return await updates.apply(when);
  } catch (error) {
    return error;
  }
}

test("a check that fails after one that offered a version does not let Restart quit on the old answer", async () => {
  const { updates, quits } = updater();
  try {
    await updates.check();
    expect(updates.get()).toMatchObject({ latest: "0.3.0", available: true });
    registry.failWith = 503;
    await updates.check();
    // The failed check changes nothing on the page, as before.
    expect(updates.get()).toMatchObject({ latest: "0.3.0", available: true });

    const answer = await tryApply(updates);
    await Bun.sleep(QUIET_MS);
    expect(quits).toHaveLength(0);
    expect(answer.status).toBe(409);
    expect(answer.details).toMatchObject({ reason: "not-ready" });
    expect(updates.get().applying).toBeNull();
    expect(updates.get().refused).toMatchObject({ version: "0.3.0" });
    expect(updates.get().refused!.message).toContain("could not be reached");
  } finally {
    updates.stop();
  }
});

test("a version whose tarball has gone since the last check is not restarted for", async () => {
  const { updates, quits } = updater();
  try {
    await updates.check();
    registry.platformTarballMissing = true;
    const answer = await tryApply(updates);
    await Bun.sleep(QUIET_MS);
    expect(quits).toHaveLength(0);
    expect(answer.details).toMatchObject({ reason: "not-ready" });
    expect(updates.get()).toMatchObject({ applying: null, available: false, refused: { version: "0.3.0" } });
  } finally {
    updates.stop();
  }
});

test("restart when idle waits for the last background command even between turns", async () => {
  const { updates, quits, background } = updater();
  try {
    await updates.check();
    background(2);
    expect(await tryApply(updates, "idle")).toEqual({ outcome: "waiting" });
    background(1);
    expect(updates.get().applying?.state).toBe("waiting");
    background(0);
    await waitFor(() => quits.length === 1);
  } finally {
    updates.stop();
  }
});

test("waiting for a session, then the registry fails: when the session ends hours later, the app stays open and says why", async () => {
  const { updates, quits, busy, end } = updater();
  try {
    await updates.check();
    busy("s1");
    expect(await tryApply(updates, "idle")).toEqual({ outcome: "waiting" });
    registry.failWith = 503;
    end("s1");
    await waitFor(() => updates.get().applying === null);
    await Bun.sleep(QUIET_MS);
    expect(quits).toHaveLength(0);
    expect(updates.get().refused).toMatchObject({ version: "0.3.0" });
  } finally {
    updates.stop();
  }
});

test("a check that names a newer version not served yet, while waiting, does not get it installed when the session ends", async () => {
  // Long enough that the retries are not all spent before the tarball comes.
  const { updates, quits, busy, end } = updater(400);
  try {
    await updates.check();
    busy("s1");
    await tryApply(updates, "idle");
    registry.latest = "0.4.0";
    registry.platformTarballMissing = true;
    await updates.check();
    expect(updates.get()).toMatchObject({ latest: "0.4.0", available: false, applying: { state: "waiting" } });

    end("s1");
    await waitFor(() => updates.get().applying === null);
    await Bun.sleep(QUIET_MS);
    expect(quits).toHaveLength(0);
    expect(updates.get().refused).toMatchObject({ version: "0.4.0" });

    // Asked again soon; once npm can serve all of it, it is offered again.
    registry.platformTarballMissing = false;
    await waitFor(() => updates.get().available);
    expect(updates.get()).toMatchObject({ latest: "0.4.0", applying: null });
  } finally {
    updates.stop();
  }
});

test("Restart asked for twice while the registry is asked again starts one helper; a confirmed version quits once", async () => {
  const { updates, quits } = updater();
  try {
    await updates.check();
    const [first, second] = await Promise.all([tryApply(updates), tryApply(updates, "now")]);
    expect(first).toEqual({ outcome: "restarting" });
    expect(second).toEqual({ outcome: "restarting" });
    await waitFor(() => quits.length > 0);
    await Bun.sleep(QUIET_MS);
    expect(quits).toHaveLength(1);
    expect(updates.get()).toMatchObject({ applying: { state: "restarting" }, refused: null });
  } finally {
    updates.stop();
  }
});

test("an unforced restart reports new work and still allows explicit restart now", async () => {
  const { updates, quits, background } = updater();
  try {
    await updates.check();
    const pending = tryApply(updates);
    background(1);
    expect((await pending).details).toMatchObject({ reason: "running", running: 1 });
    expect(updates.get().applying).toBeNull();
    expect(await tryApply(updates, "now")).toEqual({ outcome: "restarting" });
    await waitFor(() => quits.length === 1);
  } finally { updates.stop(); }
});

test("restart when idle checks again after the registry answers", async () => {
  const { updates, quits, busy, end } = updater();
  try {
    await updates.check();
    busy("s1");
    await tryApply(updates, "idle");
    const checkedAt = updates.get().checkedAt;
    end("s1");
    busy("second");
    // The registry asked again has answered: nothing is left to quit on.
    await waitFor(() => updates.get().checkedAt !== checkedAt);
    await Bun.sleep(QUIET_MS);
    expect(quits).toHaveLength(0);
    expect(updates.get().applying?.state).toBe("waiting");
    end("second");
    await waitFor(() => quits.length === 1);
  } finally {
    updates.stop();
  }
});

test("Cancel while the registry is asked again, on the way from waiting to restarting, keeps the app open", async () => {
  const { updates, quits, busy, end } = updater();
  try {
    await updates.check();
    busy("s1");
    await tryApply(updates, "idle");
    const checkedAt = updates.get().checkedAt;
    end("s1");
    updates.cancel();
    expect(updates.get().applying).toBeNull();
    // The registry asked again has answered: nothing is left to quit on.
    await waitFor(() => updates.get().checkedAt !== checkedAt);
    await Bun.sleep(QUIET_MS);
    expect(quits).toHaveLength(0);
    expect(updates.get().applying).toBeNull();
  } finally {
    updates.stop();
  }
});

// ------------------------------------------------- coming back to the window

/** An updater whose clock the test moves; nothing is checked until the test says so. */
function clocked(env: Record<string, string>) {
  process.env.QM_HOME = box.home;
  let now = 1_000_000_000_000;
  const sessions = { watch: () => () => {} } as unknown as LiveSessions;
  const updates = new Updates(sessions, env, () => {}, 20, () => now);
  return { updates, later: (ms: number) => (now += ms) };
}

test("coming back within the hour of the last check does not ask the registry", async () => {
  const { updates, later } = clocked(npmEnv());
  try {
    await updates.check();
    const before = registry.requests.length;
    expect(before).toBeGreaterThan(0);
    later(STALE_AFTER_MS - 1);
    await updates.checkIfStale();
    expect(registry.requests.length).toBe(before);
  } finally {
    updates.stop();
  }
});

test("coming back more than an hour after the last check asks once, and a newer version shows", async () => {
  const { updates, later } = clocked(npmEnv());
  try {
    // The launch check: how many requests one check makes.
    await updates.check();
    const oneCheck = registry.requests.length;
    registry.latest = "0.4.0";
    later(STALE_AFTER_MS + 1);
    // Two at once, as focus and visibility come together: one check.
    const [state] = await Promise.all([updates.checkIfStale(), updates.checkIfStale()]);
    expect(registry.requests.length).toBe(2 * oneCheck);
    expect(state).toMatchObject({ latest: "0.4.0", available: true });
    // Just checked: the next return asks nothing.
    await updates.checkIfStale();
    expect(registry.requests.length).toBe(2 * oneCheck);
  } finally {
    updates.stop();
  }
});

test("coming back does not check when checks are off or the install is not npm", async () => {
  for (const env of [npmEnv({ QM_UPDATE_CHECK: "0" }), npmEnv({ QM_INSTALL: "other" })]) {
    const { updates, later } = clocked(env);
    try {
      later(STALE_AFTER_MS * 10);
      const state = await updates.checkIfStale();
      expect(state.latest).toBeNull();
    } finally {
      updates.stop();
    }
  }
  expect(registry.requests.length).toBe(0);
});
