import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { startFakeRegistry, type FakeRegistry } from "./fake-registry.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The update banner (self-update of an npm install), driven in the installed
 * Edge through Playwright against the real `qm serve`, a fake npm registry and
 * a fake launcher whose update.js only writes down that it ran. Restart never
 * stops a running turn unasked.
 */

let browser: Browser;
let page: Page;
let box: Sandbox;
let registry: FakeRegistry;
let fake: FakeProvider;
let core: Served | undefined;
let launcher: string;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  box = sandbox();
  registry = startFakeRegistry({ latest: "0.3.0" });
  fake = startFakeProvider();
  const root = join(box.home, "..");
  launcher = join(root, "launcher-bin");
  mkdirSync(launcher, { recursive: true });
  writeFileSync(join(launcher, "update.js"), `require("node:fs").writeFileSync(require("node:path").join(__dirname, "ran"), "yes");\n`);
  writeFileSync(join(root, "user.npmrc"), "");
  page = await browser.newPage();
});

afterEach(async () => {
  fake.release();
  await page.close();
  await core?.stop();
  core = undefined;
  await registry.stop();
  await fake.stop();
  box.cleanup();
});

async function open(env: Record<string, string> = {}) {
  const root = join(box.home, "..");
  core = await serve(box, {
    QM_INSTALL: "npm",
    QM_INSTALL_VERSION: "0.2.0",
    QM_INSTALL_PREFIX: join(root, "npm-prefix"),
    QM_INSTALL_LAUNCHER: launcher,
    QM_INSTALL_NODE: process.execPath,
    NPM_CONFIG_USERCONFIG: join(root, "user.npmrc"),
    npm_config_registry: registry.url,
    QM_ANTHROPIC_BASE_URL: fake.url,
    QM_RETRY_BASE_MS: "0",
    QM_NO_BROWSER: "1",
    ...env,
  });
  await page.goto(core.open);
}

const banner = () => page.locator("#sidebar .update-banner");

test("a newer version shows a quiet banner; Restart to update starts the helper and says it is restarting", async () => {
  await open();
  await banner().getByText("Quartermaster 0.3.0 is ready").waitFor();
  expect(await banner().getByRole("link", { name: "What's new" }).getAttribute("href")).toBe(
    "https://github.com/alanw707/quartermaster/releases/tag/v0.3.0",
  );
  await banner().getByRole("button", { name: "Restart to update" }).click();
  await banner().getByText("Restarting to update…").waitFor();
  for (let i = 0; i < 100 && !(await Bun.file(join(launcher, "ran")).exists()); i++) await Bun.sleep(50);
  expect(await Bun.file(join(launcher, "ran")).exists()).toBe(true);
}, 30_000);

test("while a turn runs, Restart asks; 'when they finish' waits and can be cancelled; Later puts the banner away", async () => {
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  await open();
  await banner().getByText("Quartermaster 0.3.0 is ready").waitFor();
  const started = await core!.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
  });
  const { id } = (await started.json()) as { id: string };
  fake.script({ chunks: ["Slow ", "reply."], holdLast: true });
  await core!.api(`/api/sessions/${id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "hi" }) });
  for (let i = 0; i < 100 && fake.requests.length === 0; i++) await Bun.sleep(50);

  await banner().getByRole("button", { name: "Restart to update" }).click();
  await banner().getByText("1 session is running. Restarting ends its turn.").waitFor();
  await banner().getByRole("button", { name: "Restart when it finishes" }).click();
  await banner().getByText("Restarting when the running session finishes.").waitFor();
  await banner().getByRole("button", { name: "Cancel" }).click();
  await banner().getByRole("button", { name: "Restart to update" }).waitFor();
  expect(await Bun.file(join(launcher, "ran")).exists()).toBe(false);

  // A narrow window hides the sidebar, and the notice with it: its button says one waits.
  await page.setViewportSize({ width: 640, height: 700 });
  await page.locator(".nav-trigger.has-update").waitFor();
  await page.setViewportSize({ width: 1280, height: 720 });
  await banner().getByRole("button", { name: "Later" }).click();
  await banner().waitFor({ state: "detached" });
}, 30_000);

test("a failed update is reported at the next launch until dismissed; an install that cannot update shows nothing", async () => {
  mkdirSync(box.home, { recursive: true });
  writeFileSync(join(box.home, "update.json"), JSON.stringify({ version: "0.3.0", ok: false, message: "npm install exited with code 1" }));
  await open();
  await banner().getByText("The update to 0.3.0 did not install.").waitFor();
  expect(await banner().textContent()).toContain("npm install exited with code 1. This is still 0.2.0.");
  await banner().getByRole("button", { name: "Dismiss" }).click();
  // Dismissed, the newer version is offered again.
  await banner().getByText("Quartermaster 0.3.0 is ready").waitFor();
  await page.close();
  await core!.stop();

  page = await browser.newPage();
  await open({ QM_INSTALL: "npx" });
  await page.locator("#sidebar").waitFor();
  await Bun.sleep(500);
  expect(await banner().count()).toBe(0);
}, 30_000);

test("Settings names the version running, with its commit and how it was installed on hover, for every install", async () => {
  await open();
  const settings = async () => {
    await page.getByRole("button", { name: "App menu" }).click();
    await page.locator("#app-menu").getByRole("link", { name: "Settings", exact: true }).click();
  };
  await settings();
  const version = page.locator("#settings #app-version");
  await version.getByText("Quartermaster 0.2.0").waitFor();
  expect(await version.getAttribute("title")).toMatch(/^commit [0-9a-f]{7,}(-dirty)?, installed with npm, updates itself$/);
  await page.close();
  await core!.stop();

  // A copy that does not update itself still says which version it is.
  page = await browser.newPage();
  await open({ QM_INSTALL: "", QM_INSTALL_VERSION: "" });
  await settings();
  await page.locator("#settings #app-version").getByText(/^Quartermaster \d+\.\d+\.\d+/).waitFor();
  expect(await page.locator("#settings #app-version").getAttribute("title")).toContain("installed from a release file, or built from source");
}, 30_000);
