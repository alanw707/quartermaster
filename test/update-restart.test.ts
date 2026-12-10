import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { startFakeRegistry, type FakeRegistry } from "./fake-registry.ts";
import { MAX_UNREADY_RETRIES, Updates } from "../src/serve/update-api.ts";
import type { LiveSessions } from "../src/serve/live-sessions.ts";

/**
 * Self-update, the two ways it could go quietly wrong: a helper that cannot
 * start (the app must not quit, and the banner says why), and a version whose
 * platform tarball is never served (asked again a few times, not forever).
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

async function waitFor(ready: () => Promise<boolean> | boolean, tries = 100): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (await ready()) return;
    await Bun.sleep(50);
  }
  throw new Error("timed out");
}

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
  await Bun.sleep(200);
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
    await Bun.sleep(300);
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
