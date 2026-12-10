import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { startFakeRegistry, type FakeRegistry } from "./fake-registry.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The sidebar with many sessions and an update under way, driven in the
 * installed Edge through Playwright against the real `qm serve`: only the
 * sessions scroll, a folder's collapse stays with it as the groups reorder,
 * and the update banner keeps its Cancel while an update waits.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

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
  await box.run(["login", "anthropic"], KEY + "\n");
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

async function open() {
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
  });
  await page.goto(core.open);
}

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function startByApi(cwd = box.work): Promise<string> {
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd, permissionLevel: "ask" });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as any).id as string;
  await page.locator(`#sidebar [data-session="${id}"]`).waitFor({ state: "attached" });
  return id;
}

const banner = () => page.locator("#sidebar .update-banner");
const group = (folder: string) => page.locator("#sidebar details.folder", { has: page.locator(`summary[title="${folder.replace(/\\/g, "\\\\")}"]`) });

test("with many sessions only they scroll: the update banner, Settings and the version stay in view", async () => {
  await page.setViewportSize({ width: 1200, height: 480 });
  await open();
  await banner().getByText("Quartermaster 0.3.0 is ready").waitFor();
  for (let i = 0; i < 10; i++) await startByApi();

  // How much more each holds than it shows: the sessions overflow, the sidebar as a whole does not.
  const overflow = (selector: string) => page.locator(selector).evaluate((element: any) => element.scrollHeight - element.clientHeight);
  expect(await overflow("#sidebar .sidebar-sessions")).toBeGreaterThan(0);
  expect(await overflow("#sidebar")).toBeLessThanOrEqual(0);
  for (const locator of [banner(), page.locator("#sidebar .sidebar-footer").getByRole("link", { name: "Settings" }), page.locator("#app-version")]) {
    const box = (await locator.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(480);
  }
}, 30_000);

test("a collapsed folder stays collapsed when a newer session moves its group to the top", async () => {
  const other = join(box.home, "..", "other-project");
  mkdirSync(other, { recursive: true });
  await open();
  // Ids sort by their start second: a second apart, the order is certain.
  await startByApi(box.work);
  await Bun.sleep(1100);
  await startByApi(other);
  // The newest session's folder is listed first.
  expect(await page.locator("#sidebar details.folder summary").first().getAttribute("title")).toBe(other);

  await group(box.work).locator("summary").click();
  expect(await group(box.work).getAttribute("open")).toBeNull();
  await Bun.sleep(1100);
  await startByApi(box.work);
  for (let i = 0; i < 100 && (await page.locator("#sidebar details.folder summary").first().getAttribute("title")) !== box.work; i++) await Bun.sleep(50);
  expect(await page.locator("#sidebar details.folder summary").first().getAttribute("title")).toBe(box.work);
  expect(await group(box.work).getAttribute("open")).toBeNull();
  expect(await group(other).getAttribute("open")).not.toBeNull();
}, 30_000);

test("waiting to restart, the banner and its Cancel stay even when a later check cannot reach the new version's tarball", async () => {
  await open();
  await banner().getByText("Quartermaster 0.3.0 is ready").waitFor();
  const id = await startByApi();
  fake.script({ chunks: ["Slow ", "reply."], holdLast: true });
  await post(`/api/sessions/${id}/messages`, { text: "hi" });
  for (let i = 0; i < 100 && fake.requests.length === 0; i++) await Bun.sleep(50);

  await banner().getByRole("button", { name: "Restart to update" }).click();
  await banner().getByRole("button", { name: "Restart when they finish" }).click();
  await banner().getByText("Restarting when the running session finishes.").waitFor();

  registry.platformTarballMissing = true;
  expect(await (await post("/api/update/check")).json()).toMatchObject({ available: false, applying: { state: "waiting" } });
  await Bun.sleep(300);
  await banner().getByRole("button", { name: "Cancel" }).click();
  expect(await Bun.file(join(launcher, "ran")).exists()).toBe(false);
}, 30_000);
