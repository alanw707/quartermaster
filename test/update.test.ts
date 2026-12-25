import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { startFakeRegistry, type FakeRegistry } from "./fake-registry.ts";
import { installOf, npmRegistry } from "../src/update.ts";
import { startFakeProvider } from "./fake-provider.ts";

/**
 * Self-update for an npm install (the core's side): `qm serve` checks the
 * user's npm registry for a newer `@alanw707/quartermaster` and tells the
 * page. The launcher's environment (QM_INSTALL_*) says how it was installed;
 * the registry is a fake, named the way npm is told one: `npm_config_registry`
 * or an `.npmrc`. No test reaches the real registry.
 */

let box: Sandbox;
let registry: FakeRegistry;
let core: Served | undefined;
/** Stands for npm's global prefix: holds the shims and `etc/npmrc`. */
let prefix: string;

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
  box.cleanup();
});

/** The environment the launcher gives an npm install, with a registry and an empty user .npmrc. */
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

/** The update state once the launch check has answered. */
async function checked(served: Served): Promise<any> {
  for (let i = 0; i < 100; i++) {
    const state = await served.json("/api/update");
    if (state.checkedAt) return state;
    await Bun.sleep(50);
  }
  throw new Error("the launch check never finished");
}

test("an npm install learns of a newer version at launch, asking the registry for the abbreviated document", async () => {
  core = await serve(box, npmEnv());
  const state = await checked(core);
  expect(state).toMatchObject({
    install: "npm",
    current: "0.2.0",
    latest: "0.3.0",
    available: true,
    notes: "https://github.com/alanw707/quartermaster/releases/tag/v0.3.0",
  });
  expect(registry.requests[0]!.path).toBe("/@alanw707%2fquartermaster");
  expect(registry.requests[0]!.accept).toBe("application/vnd.npm.install-v1+json");
  // A newer version is offered only once both packages' tarballs answer: each package's document, then a HEAD.
  const platform = `quartermaster-${process.platform}-${process.arch}`;
  expect(registry.requests.slice(1).map((r) => `${r.method} ${decodeURIComponent(r.path)}`)).toEqual([
    "GET /@alanw707/quartermaster",
    "HEAD /@alanw707/quartermaster/-/quartermaster-0.3.0.tgz",
    `GET /@alanw707/${platform}`,
    `HEAD /@alanw707/${platform}/-/${platform}-0.3.0.tgz`,
  ]);

  const network = await core.json("/api/network");
  expect(network.entries[0]).toMatchObject({ provider: "npm", feature: "update check", status: 200 });
});

test("the registry is the user's: a scoped registry in .npmrc wins over npm_config_registry, and the global npmrc is read", () => {
  const home = join(box.home, "..");
  const userconfig = join(home, "user.npmrc");
  const env = { NPM_CONFIG_USERCONFIG: userconfig, MIRROR: "mirror.example" };
  writeFileSync(userconfig, "");
  expect(npmRegistry({ env, prefix })).toBe("https://registry.npmjs.org/");

  mkdirSync(join(prefix, "etc"), { recursive: true });
  writeFileSync(join(prefix, "etc", "npmrc"), "registry=https://global.example/npm\n");
  expect(npmRegistry({ env, prefix })).toBe("https://global.example/npm/");

  writeFileSync(userconfig, "; a comment\nregistry = https://user.example/\n");
  expect(npmRegistry({ env, prefix })).toBe("https://user.example/");
  expect(npmRegistry({ env: { ...env, npm_config_registry: "https://env.example/" }, prefix })).toBe("https://env.example/");

  writeFileSync(userconfig, "registry=https://user.example/\n@alanw707:registry=https://${MIRROR}/api/npm/\n");
  expect(npmRegistry({ env: { ...env, npm_config_registry: "https://env.example/" }, prefix })).toBe("https://mirror.example/api/npm/");
});

test("the check goes to a registry named in the user's .npmrc", async () => {
  const userconfig = join(box.home, "..", "mirror.npmrc");
  writeFileSync(userconfig, `@alanw707:registry=${registry.url}\n`);
  const env = npmEnv({ NPM_CONFIG_USERCONFIG: userconfig, npm_config_registry: "http://127.0.0.1:9/" });
  core = await serve(box, env);
  expect((await checked(core)).latest).toBe("0.3.0");
});

test("a version the registry names before npm can serve its exes is not offered yet, and is once it can", async () => {
  registry.platformTarballMissing = true;
  core = await serve(box, npmEnv());
  expect(await checked(core)).toMatchObject({ latest: "0.3.0", available: false });
  registry.platformTarballMissing = false;
  const again = await (await core.api("/api/update/check", { method: "POST" })).json();
  expect(again).toMatchObject({ latest: "0.3.0", available: true });
});

test("the same version is not an update, nor is an older one", async () => {
  registry.latest = "0.2.0";
  core = await serve(box, npmEnv());
  expect(await checked(core)).toMatchObject({ latest: "0.2.0", available: false });
  registry.latest = "0.1.9";
  expect(await core.json("/api/update")).toMatchObject({ available: false });
  const again = await (await core.api("/api/update/check", { method: "POST" })).json();
  expect(again).toMatchObject({ latest: "0.1.9", available: false });
});

test("a failed check is silent: no state changes, only its network-log line", async () => {
  registry.failWith = 503;
  core = await serve(box, npmEnv());
  await waitFor(async () => (await core!.json("/api/network")).entries.length > 0);
  const state = await core.json("/api/update");
  expect(state).toMatchObject({ latest: null, available: false, checkedAt: null, failure: null });
  expect((await core.json("/api/network")).entries[0]).toMatchObject({ provider: "npm", feature: "update check", status: 503 });
});

test("npx, a project's copy and the setup exe never check; nor does an npm install with the check turned off", async () => {
  for (const env of [
    npmEnv({ QM_INSTALL: "npx" }),
    npmEnv({ QM_INSTALL: "npm-local" }),
    npmEnv({ QM_INSTALL: "" }),
    npmEnv({ QM_UPDATE_CHECK: "0" }),
  ]) {
    core = await serve(box, env);
    await Bun.sleep(300);
    expect(await core.json("/api/update")).toMatchObject({ canUpdate: false, checkedAt: null });
    await core.stop();
    core = undefined;
  }
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ updates: { check: false } }));
  core = await serve(box, npmEnv());
  await Bun.sleep(300);
  expect(registry.requests).toEqual([]);
});

/** Wait until `ready` is true, for up to five seconds. */
const waitFor = (ready: () => Promise<boolean>) => eventually(ready.toString(), ready, { timeout: 5_000, interval: 50 });

// ------------------------------------------------------------------ applying

/** A launcher `bin` whose update.js only writes down how it was started, to `ran.json`. */
function fakeLauncher(): string {
  const bin = join(box.home, "..", "launcher-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "update.js"),
    `require("node:fs").writeFileSync(require("node:path").join(__dirname, "ran.json"), JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));\n`,
  );
  return bin;
}

/** An npm install that can update: with the launcher's bin and node (bun runs the fake update.js). */
function updatableEnv(extra: Record<string, string> = {}): Record<string, string> {
  return npmEnv({ QM_INSTALL_LAUNCHER: fakeLauncher(), QM_INSTALL_NODE: process.execPath, ...extra });
}

/** The lines `qm serve` prints on stdout after its address line. */
function laterLines(served: Served) {
  const lines: string[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    let buffered = "";
    for await (const chunk of served.child.stdout as unknown as AsyncIterable<Uint8Array>) {
      buffered += decoder.decode(chunk, { stream: true });
      for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
        lines.push(buffered.slice(0, i));
        buffered = buffered.slice(i + 1);
      }
    }
  })();
  return lines;
}

const applyUpdate = (served: Served, body: unknown = {}) =>
  served.api("/api/update/apply", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("applying is refused for an install that cannot update itself, and when there is nothing newer", async () => {
  core = await serve(box, npmEnv({ QM_INSTALL: "npx" }));
  let response = await applyUpdate(core);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ reason: "not-npm" });
  await core.stop();

  registry.latest = "0.2.0";
  core = await serve(box, updatableEnv());
  await checked(core);
  response = await applyUpdate(core);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ reason: "none" });
});

test("with no session running, applying starts the helper with what it needs and tells the app to quit", async () => {
  const env = updatableEnv({ QM_APP_PID: "4242" });
  core = await serve(box, env);
  const lines = laterLines(core);
  await checked(core);

  const response = await applyUpdate(core);
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ outcome: "restarting" });
  await waitFor(async () => lines.includes(JSON.stringify({ exit: "update" })));
  expect(await core.json("/api/update")).toMatchObject({ applying: { state: "restarting" } });

  const ran = join(env.QM_INSTALL_LAUNCHER!, "ran.json");
  await waitFor(async () => Bun.file(ran).exists());
  const { argv, cwd } = JSON.parse(await Bun.file(ran).text());
  const arg = (name: string) => argv[argv.indexOf(name) + 1];
  expect(arg("--version")).toBe("0.3.0");
  expect(arg("--prefix")).toBe(prefix);
  expect(arg("--launcher")).toBe(env.QM_INSTALL_LAUNCHER);
  expect(arg("--wait")).toBe(`${core.child.pid},4242`);
  expect(arg("--result")).toBe(join(box.home, "update.json"));
  expect(arg("--log")).toBe(join(box.home, "update.log"));
  // Not inside the package npm is about to replace, which Windows would then refuse to remove.
  expect(cwd.toLowerCase()).not.toContain(env.QM_INSTALL_LAUNCHER!.toLowerCase());
});

test("while a turn runs, applying asks first; 'idle' waits for the turn to end, then restarts, and the stream tells each step", async () => {
  const fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    core = await serve(box, updatableEnv({ QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" }));
    const lines = laterLines(core);
    await checked(core);
    const updates = followUpdates(core);

    const started = await core.api("/api/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
    });
    const startedBody: any = await started.json();
    if (started.status !== 201) throw new Error(JSON.stringify(startedBody));
    const id: string = startedBody.id;
    fake.script({ chunks: ["Slow ", "reply."], holdLast: true });
    await core.api(`/api/sessions/${id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "hi" }) });
    await waitFor(async () => fake.requests.length > 0);

    let response = await applyUpdate(core);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "running", running: 1 });

    response = await applyUpdate(core, { when: "idle" });
    expect(await response.json()).toEqual({ outcome: "waiting" });
    await waitFor(async () => updates.some((u) => u.applying?.state === "waiting"));
    await Bun.sleep(200);
    expect(lines).not.toContain(JSON.stringify({ exit: "update" }));

    fake.release();
    await waitFor(async () => lines.includes(JSON.stringify({ exit: "update" })));
    await waitFor(async () => updates.some((u) => u.applying?.state === "restarting"));
  } finally {
    fake.release();
    await core?.stop();
    core = undefined;
    await fake.stop();
  }
});

test("a failed update's report is dropped once the running version has it", async () => {
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "update.json"), JSON.stringify({ version: "0.2.0", ok: false, message: "npm installed 0.2.0 without the app" }));
  core = await serve(box, updatableEnv());
  expect((await core.json("/api/update")).failure).toBeNull();
  expect(await Bun.file(join(box.home, "update.json")).exists()).toBe(false);
});

test("waiting can be cancelled, and a failed update's report is shown until dismissed", async () => {
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "update.json"), JSON.stringify({ version: "0.3.0", ok: false, message: "npm install exited with code 1" }));
  core = await serve(box, updatableEnv());
  expect((await core.json("/api/update")).failure).toEqual({
    version: "0.3.0",
    message: "npm install exited with code 1",
    log: join(box.home, "update.log"),
  });
  const dismissed: any = await (await core.api("/api/update/dismiss", { method: "POST" })).json();
  expect(dismissed.failure).toBeNull();
  expect(await Bun.file(join(box.home, "update.json")).exists()).toBe(false);
  expect(((await (await core.api("/api/update/cancel", { method: "POST" })).json()) as any).applying).toBeNull();
});

/** Every `update` event on the session list's stream. */
function followUpdates(served: Served): any[] {
  const seen: any[] = [];
  void (async () => {
    const response = await served.api("/api/sessions/events");
    const decoder = new TextDecoder();
    let buffered = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffered += decoder.decode(chunk, { stream: true });
      for (let i = buffered.indexOf("\n\n"); i >= 0; i = buffered.indexOf("\n\n")) {
        const event = JSON.parse(buffered.slice(0, i).replace(/^data: /, ""));
        buffered = buffered.slice(i + 2);
        if (event.type === "update") seen.push(event.update);
      }
    }
  })().catch(() => {});
  return seen;
}

// ------------------------------------------------------------------ qm update

test("qm update --json says what the launcher's `qm update` needs: the versions, and whether this copy can update", async () => {
  const { code, stdout } = await box.run(["update", "--json"], "", updatableEnv());
  expect(code).toBe(0);
  expect(JSON.parse(stdout)).toEqual({ install: "npm", current: "0.2.0", latest: "0.3.0", available: true, canUpdate: true, prefix });
});

test("qm update says a version npm cannot serve whole yet is being published, and offers nothing", async () => {
  registry.platformTarballMissing = true;
  const run = await box.run(["update"], "", updatableEnv());
  expect(run.code).toBe(0);
  expect(run.stdout).toContain("0.3.0 is being published");
  expect(run.stdout).not.toContain("npm install -g");
  const json = await box.run(["update", "--json"], "", updatableEnv());
  expect(JSON.parse(json.stdout)).toMatchObject({ latest: "0.3.0", available: false });
});

test("qm update outside an npm install says how to update by hand; a registry that fails is an error", async () => {
  let run = await box.run(["update"], "", npmEnv({ QM_INSTALL: "" }));
  expect(run.code).toBe(0);
  expect(run.stdout).toContain("https://github.com/alanw707/quartermaster/releases");
  expect(registry.requests).toEqual([]);

  registry.failWith = 500;
  run = await box.run(["update", "--json"], "", updatableEnv());
  expect(run.code).toBe(1);
  expect(run.stderr).toContain("the registry answered 500");
});

test("an app started without the launcher, as from the desktop shortcut, still knows its global npm install", () => {
  const scope = join(prefix, "node_modules", "@alanw707");
  const launcher = join(scope, "quartermaster");
  mkdirSync(join(launcher, "bin"), { recursive: true });
  writeFileSync(join(launcher, "package.json"), JSON.stringify({ version: "0.2.0" }));
  writeFileSync(join(launcher, "bin", "update.js"), "");
  writeFileSync(join(prefix, "quartermaster.cmd"), "");
  writeFileSync(join(prefix, "node.exe"), "");
  const found = { kind: "npm", version: "0.2.0", prefix, launcher: join(launcher, "bin"), node: join(prefix, "node.exe") } as const;

  // npm puts the platform package inside the launcher's node_modules, or hoists it beside the launcher.
  expect(installOf({}, join(launcher, "node_modules", "@alanw707", "quartermaster-win32-x64", "qm.exe"))).toEqual(found);
  expect(installOf({}, join(scope, "quartermaster-win32-x64", "qm.exe"))).toEqual(found);

  // The installer's copy, and a project's (no shim in the prefix), are not ours to update.
  expect(installOf({}, join(prefix, "Quartermaster", "qm.exe")).kind).toBe("other");
  rmSync(join(prefix, "quartermaster.cmd"));
  expect(installOf({}, join(scope, "quartermaster-win32-x64", "qm.exe")).kind).toBe("other");
});
