import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The project view (milestone eight, ticket 08), in the installed Edge through Playwright against
 * the real `qm serve` with the fake provider: each sidebar folder's heading says its branch and,
 * for a worktree, "worktree of <repo>"; the tooltip identifies a session that changed files this turn.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  git(box.work, "init", "-q", "-b", "main");
  writeFileSync(join(box.work, "a.txt"), "a\n");
  git(box.work, "add", "a.txt");
  git(box.work, "commit", "-q", "-m", "first");
  page = await browser.newPage();
});

afterEach(async () => {
  await page.close();
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function open() {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0", QM_NO_BROWSER: "1" });
  await page.goto(core.open);
}

async function start(fields: Record<string, unknown> = {}): Promise<{ id: string; cwd: string }> {
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits", ...fields });
  expect(response.status).toBe(201);
  const body = (await response.json()) as any;
  return { id: body.id, cwd: body.session.cwd };
}

const group = (folder: string) => page.locator("#sidebar .folder-group", { has: page.locator(`summary[title="${folder.replace(/\\/g, "\\\\")}"]`) });
const changed = (id: string) => page.locator(`#sidebar [data-session="${id}"] a[title*="changed files this turn"]`);

test("a folder's heading shows its branch, a worktree's says whose worktree it is, and a folder outside git shows neither", async () => {
  const plain = join(box.home, "..", "plain");
  mkdirSync(plain, { recursive: true });
  await open();
  await start();
  const inTree = await start({ workIn: "worktree" });
  await start({ cwd: plain });

  const main = group(box.work);
  await expect(main.locator(".folder-branch").textContent()).resolves.toBe("main");
  expect(await main.locator(".folder-worktree").count()).toBe(0);

  // The worktree session groups under the worktree's own folder.
  const tree = group(inTree.cwd);
  await tree.locator(`[data-session="${inTree.id}"]`).waitFor();
  await expect(tree.locator(".folder-branch").textContent()).resolves.toBe(`qm/${inTree.id.split("-").at(-1)}`);
  expect(await tree.locator(".folder-worktree").textContent()).toBe(`worktree of ${basename(box.work)}`);

  // Revealing actions must not push the branch or the sessions below it down.
  const heading = tree.locator(".folder-head");
  const actions = tree.locator(".folder-actions .sidebar-edit");
  const geometry = () => tree.evaluate(folder => [".folder-head", ".folder-git", ".session-item"].map(selector => {
    const { top, height } = folder.querySelector(selector)!.getBoundingClientRect();
    return { top, height };
  }));
  await page.mouse.move(600, 300);
  const resting = await geometry();
  await heading.hover();
  expect(await actions.first().evaluate(button => button.ownerDocument.defaultView!.getComputedStyle(button).opacity)).toBe("1");
  expect(await geometry()).toEqual(resting);
  await page.mouse.move(600, 300);
  expect(await geometry()).toEqual(resting);
  await actions.first().focus();
  expect(await geometry()).toEqual(resting);

  const outside = group(plain);
  await outside.locator("summary").waitFor();
  // Told after the snapshot: give it the moment the others took, then still nothing.
  await Bun.sleep(300);
  expect(await outside.locator(".folder-git").count()).toBe(0);
  expect(await outside.locator("summary").textContent()).toBe("plain");

  // A branch switched outside shows on the page's next load (or when a session there starts or ends).
  git(box.work, "switch", "-q", "-c", "feature");
  // (A fresh page: a reload in this one would wait on the closed page's streams for a free connection.)
  await page.close();
  page = await browser.newPage();
  await page.goto(core!.open);
  await expect(group(box.work).locator(".folder-branch").textContent()).resolves.toBe("feature");
}, 60_000);

test("the tooltip identifies a session whose turn changed files, until its next turn starts", async () => {
  await open();
  const { id } = await start();
  await page.locator(`#sidebar [data-session="${id}"]`).waitFor();
  expect(await changed(id).count()).toBe(0);

  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "one.txt", content: "one\n" } } },
    { chunks: ["Done."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "write one" })).status).toBe(202);
  await changed(id).waitFor();
  // Kept once the turn is over.
  await page.locator(`#sidebar [data-session="${id}"].idle`).waitFor();
  expect(await changed(id).count()).toBe(1);

  // A turn that changes nothing clears it as it starts.
  fake.script({ chunks: ["Nothing", " to change."], holdLast: true });
  expect((await post(`/api/sessions/${id}/messages`, { text: "just talk" })).status).toBe(202);
  await page.locator(`#sidebar [data-session="${id}"].busy`).waitFor();
  expect(await changed(id).count()).toBe(0);
  fake.release();
  await page.locator(`#sidebar [data-session="${id}"].idle`).waitFor();
  expect(await changed(id).count()).toBe(0);
}, 60_000);
