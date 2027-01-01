import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served, setPermissionLevel } from "./harness.ts";
import { openSettingsPage } from "./settings-navigation.ts";

/**
 * Shorter paths through Settings search and folder selection (GitHub #109), in the installed
 * Edge through Playwright against the real `qm serve`: a nested control found by name and
 * reached from the keyboard without indexing secret values, and a folder that is typed, picked
 * from the recent folders or from the dialog agreeing with what the form says, on a slow drive
 * and after an error.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SECRET = "tok-very-secret-9f2c";

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(() => {
  fake = startFakeProvider();
  box = sandbox();
});

afterEach(async () => {
  await page?.close();
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

/** Hold every `/api/work-in` answer until `release()`: a folder check on a slow drive. */
async function slowFolderChecks(target: Page) {
  let held: Route[] = [];
  let slow = false;
  await target.route(/\/api\/(work-in|folders\/check)\?/, (route) => {
    if (slow) held.push(route);
    else void route.continue();
  });
  return {
    hold: () => { slow = true; },
    release: () => { slow = false; for (const route of held) void route.continue(); held = []; },
    /** Answer the newest held check first, and the older ones only after it has been applied. */
    async releaseNewestFirst() {
      slow = false;
      const [newest, ...older] = held.reverse();
      held = [];
      await newest?.continue();
      await target.waitForTimeout(400);
      for (const route of older) await route.continue();
    },
  };
}

/** The focused element's name and the section it is in. */
const focused = () => page.evaluate(() => {
  const el = (globalThis as any).document.activeElement as { getAttribute(name: string): string | null; textContent: string | null; closest(selector: string): { id: string } | null } | null;
  return el ? { label: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "", inside: el.closest("section")?.id ?? "" } : null;
});

test("search finds a skill and an MCP server by name, never by a secret, and the keyboard carries on from the result", async () => {
  write(join(box.home, "skills", "deploy-notes", "SKILL.md"), "---\nname: deploy-notes\ndescription: Write release notes\n---\nInstructions.\n");
  write(join(box.home, "mcp.json"), JSON.stringify({ mcpServers: { ledger: { command: join(box.work, "ledger.exe"), args: ["--token", SECRET] } } }));
  core = await serve(box);
  page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(core.open);
  await openSettingsPage(page, "Settings");
  const search = page.getByRole("searchbox", { name: "Search settings" });

  // A nested control, found by its name: one result that goes straight to it.
  await search.fill("deploy");
  await page.getByRole("button", { name: "Go to skill deploy-notes" }).click();
  await page.locator('#settings-skills [role="switch"][aria-label="Skill deploy-notes"]:focus').waitFor();

  // A secret in a server's command line is never searched, nor shown in General.
  await search.fill(SECRET);
  await search.press("Enter");
  await page.getByText("No matching settings.", { exact: false }).waitFor();
  expect(await page.getByRole("group", { name: "Matching sections" }).count()).toBe(0);
  expect(await page.locator("#settings").textContent()).not.toContain(SECRET.slice(4));

  // From the keyboard: down to the result, Enter, then Tab and Space work in the section.
  await search.fill("ledger");
  await search.press("ArrowDown");
  expect(await focused()).toEqual({ label: "Go to MCP server ledger", inside: "settings-general" });
  await page.keyboard.press("Enter");
  await page.locator('#settings-mcp [role="switch"][aria-label="MCP server ledger"]:focus').waitFor();
  await page.keyboard.press("Tab");
  expect((await focused())?.inside).toBe("settings-mcp");
  await page.keyboard.press("Shift+Tab");
  expect(await focused()).toEqual({ label: "MCP server ledger", inside: "settings-mcp" });
  await page.keyboard.press("Space");
  await page.locator('[role="switch"][aria-label="MCP server ledger"][aria-checked="false"]').waitFor();
  // The switch keeps focus through its write, so the next key still lands in the list.
  expect(await focused()).toEqual({ label: "MCP server ledger", inside: "settings-mcp" });
  expect(JSON.parse(readFileSync(join(box.home, "config.json"), "utf8"))).toEqual({ mcp: { off: ["ledger"] } });
}, 30_000);

test("Settings keeps the loaded folder and the typed path when a folder cannot be loaded, and a picked folder agrees", async () => {
  write(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ thinking: "high" }));
  const other = join(box.home, "other");
  mkdirSync(other, { recursive: true });
  core = await serve(box);
  page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.addInitScript((folder: string) => {
    (globalThis as any).__TAURI_INTERNALS__ = { invoke: async () => folder };
  }, other);
  await page.goto(core.open);
  await page.locator(".cc-top").getByRole("button", { name: "Sessions" }).click();
  await openSettingsPage(page, "Settings");
  const field = page.getByLabel("Project folder", { exact: true });
  const status = page.locator(".settings-folder [role=status]");
  await field.fill(box.work);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.locator('#settings-table tr[data-key="thinking"] .source.project').waitFor();
  expect(await status.textContent()).toContain("Project loaded");

  const missing = join(box.work, "no-such-folder");
  await field.fill(missing);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.locator(".settings-folder [role=alert]", { hasText: "no-such-folder" }).waitFor();
  // The draft is kept, the folder loaded before still applies, and the line says so.
  expect(await field.inputValue()).toBe(missing);
  expect(await page.locator('#settings-table tr[data-key="thinking"] .source.project').count()).toBe(1);
  expect(await status.textContent()).not.toContain("Project loaded");
  expect(await status.textContent()).toContain(box.work);

  // The dialog's folder fills the field, loads, and clears the error.
  await page.getByRole("button", { name: "Browse…" }).click();
  await page.locator('#settings-table tr[data-key="thinking"] .source.default').waitFor();
  expect(await field.inputValue()).toBe(other);
  expect(await page.locator(".settings-folder [role=alert]").count()).toBe(0);
  expect(await status.textContent()).toContain("Project loaded");

  // A folder whose config file is broken still loads, so it can be fixed: General says what is wrong.
  const broken = join(box.home, "broken");
  write(join(broken, ".quartermaster", "config.json"), "{ not json");
  await field.fill(broken);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.locator("#settings > [role=alert], #settings p.error", { hasText: "config.json" }).first().waitFor();
  expect(await status.textContent()).toContain("Project loaded");
  expect(await page.locator(".settings-folder [role=alert]").count()).toBe(0);

  // A slow Load overtaken by Browse: the later choice stays, and Browse waits while a Load is under way.
  const drive = await slowFolderChecks(page);
  drive.hold();
  await field.fill(box.work);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await page.locator(".settings-folder [role=status]", { hasText: "Loading…" }).waitFor();
  expect(await page.getByRole("button", { name: "Browse…" }).isDisabled()).toBe(true);
  drive.release();
  await page.locator('#settings-table tr[data-key="thinking"] .source.project').waitFor();
  expect(await status.textContent()).toContain("Project loaded");
  drive.hold();
  await field.fill(broken);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  // Typing again and loading while the first is held: only the newest answer is applied.
  await field.fill(other);
  await field.press("Enter");
  await drive.releaseNewestFirst();
  await page.locator('#settings-table tr[data-key="thinking"] .source.default').waitFor();
  await page.waitForTimeout(400);
  expect(await field.inputValue()).toBe(other);
  expect(await status.textContent()).toContain("Project loaded");
  expect(await page.locator("#settings p.error", { hasText: "config.json" }).count()).toBe(0);
}, 30_000);

test("the folder typed, picked or chosen from Recent agrees with where the session will run, on a slow drive and after an error", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  git(box.work, "init", "-q", "-b", "main");
  writeFileSync(join(box.work, "a.txt"), "a\n");
  git(box.work, "add", "a.txt");
  git(box.work, "commit", "-q", "-m", "first");
  const plain = join(box.home, "plain");
  mkdirSync(plain, { recursive: true });
  write(join(box.home, "recent-folders.json"), JSON.stringify({ folders: [box.work] }));
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.addInitScript((folder: string) => {
    (globalThis as any).__TAURI_INTERNALS__ = { invoke: async () => folder };
  }, plain);
  const drive = await slowFolderChecks(page);
  await page.goto(core.open);
  await page.locator(".cc-top").getByRole("button", { name: "Sessions" }).click();
  setPermissionLevel(box, "allow-edits");
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Provider").selectOption("anthropic");
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  const field = page.getByLabel("Project folder", { exact: true });
  const place = page.locator("#work-place");
  const start = page.getByRole("button", { name: "Start", exact: true });
  const workIn = page.getByRole("radiogroup", { name: "Work in" });

  // From Recent: the field, the Recent button and the line agree.
  await page.getByRole("group", { name: "Recent folders" }).getByRole("button", { name: box.work }).click();
  await workIn.waitFor();
  expect(await field.inputValue()).toBe(box.work);
  await place.getByText(`Runs in ${box.work} on main.`).waitFor();

  // A slow check: the last folder's facts go at once, and Start waits for the answer.
  drive.hold();
  await field.fill(plain);
  await place.getByText(`Checking ${plain}…`).waitFor();
  expect(await workIn.count()).toBe(0);
  expect(await start.isDisabled()).toBe(true);
  await page.waitForTimeout(400);
  expect(await workIn.count()).toBe(0);
  drive.release();
  await place.getByText(`Runs in ${plain}.`).waitFor();
  expect(await start.isDisabled()).toBe(false);
  expect(await page.locator(".recent-folders button.current").count()).toBe(0);

  // A folder that is not there says so before Start, and keeps what was typed and chosen.
  const missing = join(box.home, "gone");
  await field.fill(missing);
  await place.locator(".error", { hasText: missing }).waitFor();
  // Start checks it again (a drive may be back) and, still missing, refuses without starting anything.
  await start.click();
  await page.locator("#new-session-form [role=alert]", { hasText: missing }).waitFor();
  expect(box.records()).toHaveLength(0);
  expect(await field.inputValue()).toBe(missing);
  expect(await page.locator("#start-permissions").textContent()).toStartWith("Edits go ahead; commands ask first");

  // Another folder typed while Start's recheck is held: Start stops, and nothing starts unchecked.
  drive.hold();
  await start.click();
  await field.fill(plain);
  await page.waitForTimeout(400);
  drive.release();
  await place.getByText(`Runs in ${plain}.`).waitFor();
  await start.waitFor({ state: "visible" });
  expect(await start.textContent()).toBe("Start");
  expect(box.records()).toHaveLength(0);
  await field.fill(missing);
  await place.locator(".error", { hasText: missing }).waitFor();

  // The dialog's folder replaces it, and the line follows.
  await page.getByRole("button", { name: "Choose folder…" }).click();
  await place.getByText(`Runs in ${plain}.`).waitFor();
  expect(await field.inputValue()).toBe(plain);

  // Typed again with stray spaces: still the recent folder, marked as such.
  await field.fill(`  ${box.work}  `);
  await place.getByText(`Runs in ${box.work} on main.`).waitFor();
  await page.locator(".recent-folders button.current", { hasText: box.work }).waitFor();

  // A start the core refuses (the folder went meanwhile) keeps the form as it was.
  const doomed = join(box.home, "doomed");
  mkdirSync(doomed);
  await field.fill(doomed);
  await place.getByText(`Runs in ${doomed}.`).waitFor();
  rmSync(doomed, { recursive: true });
  await start.click();
  await page.locator(".problem, [role=alert]", { hasText: "does not exist" }).first().waitFor();
  expect(await field.inputValue()).toBe(doomed);
  expect(await page.locator("#start-permissions").textContent()).toStartWith("Edits go ahead; commands ask first");
  expect(box.records()).toHaveLength(0);

  // A folder reported missing that comes back: Start checks again and starts there, no retyping.
  await field.fill(missing);
  await place.locator(".error", { hasText: missing }).waitFor();
  mkdirSync(missing);
  await start.click();
  await page.getByLabel("Message").waitFor();
  expect(box.records().map((record) => record[0]?.cwd)).toEqual([missing]);
}, 45_000);

test("a jump from Settings search keeps the cursor when the recent project folder is slow to be known", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  core = await serve(box);
  page = await browser.newPage();
  page.setDefaultTimeout(7000);
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route(/\/api\/folders\/recent$/, async (route) => { await held; await route.fulfill({ json: { folders: [box.work] } }); });
  await page.goto(core.open);
  await openSettingsPage(page, "Settings");
  const jumped = (async () => {
    await page.getByRole("searchbox", { name: "Search settings" }).fill("refresh skills");
    await page.getByRole("button", { name: "Open Skills", exact: true }).click();
  })();
  // Long enough for the jump to be over before the folder is known, were it possible.
  await Bun.sleep(1200);
  answer();
  await jumped;
  await page.locator(".settings-folder [role=status]", { hasText: "Project loaded" }).waitFor();
  await page.locator("#refresh-skills").waitFor();
  await Bun.sleep(500);
  expect(await page.locator("#refresh-skills:focus").count()).toBe(1);
});
