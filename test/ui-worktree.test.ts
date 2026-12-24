import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The New session form's "Work in" choice and its default, a worktree session's facts, and the
 * removal of its worktree once it ends (milestone eight, ticket 07), in the installed Edge
 * through Playwright against the real `qm serve` with the fake provider.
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

const recordOf = (id: string) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));

/** A session in the folder, through the API, that has written a file. */
async function writingSession(): Promise<string> {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "one.txt", content: "one\n" } } },
    { chunks: ["Done."] },
  );
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" });
  expect(started.status).toBe(201);
  const { id } = (await started.json()) as any;
  expect((await post(`/api/sessions/${id}/messages`, { text: "write one" })).status).toBe(202);
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await Bun.sleep(20)) {
    if (recordOf(id).some((e) => e.type === "turn_usage")) return id;
  }
  throw new Error("the writing session's turn did not end");
}

/** Open the New session form with `folder` typed in, the provider and model chosen. */
async function newSession(folder: string) {
  await page.goto(core!.open);
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder", { exact: true }).waitFor();
  await page.getByLabel("Provider").selectOption("anthropic");
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  await page.getByLabel("Project folder", { exact: true }).fill(folder);
}

const workIn = () => page.getByRole("radiogroup", { name: "Work in" });

test("the form offers Work in for a git folder only, this folder by default while no other session here writes", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const plain = join(box.home, "plain");
  mkdirSync(plain, { recursive: true });

  await newSession(box.work);
  await workIn().waitFor();
  expect(await page.getByRole("radio", { name: "this folder" }).isChecked()).toBe(true);
  expect(await page.getByRole("radio", { name: "a new worktree" }).isChecked()).toBe(false);
  expect(await workIn().locator(".hint").textContent()).toContain("No other running session here has changed files, so this folder is the default.");

  // A folder outside git: nothing to choose.
  await page.getByLabel("Project folder", { exact: true }).fill(plain);
  await workIn().waitFor({ state: "detached" });

  // Started in the folder, as chosen: no worktree.
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await workIn().waitFor();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Message").waitFor();
  expect(await page.locator("#session-menu .facts").textContent()).toContain(`in ${box.work}`);
  expect(await page.locator("#session-menu .branch").count()).toBe(0);
}, 60_000);

test("with another session here that has changed files, a new worktree is the default and says why; the session's facts name it, and its end offers its removal", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const writer = await writingSession();

  await newSession(box.work);
  await workIn().waitFor();
  await page.getByRole("radio", { name: "a new worktree", checked: true }).waitFor();
  expect(await workIn().locator(".hint").textContent()).toContain(`Another session is running here and has changed files, so a new worktree is the default`);

  // Picked by hand, the choice stays; picked back, the worktree it is.
  await page.getByRole("radio", { name: "this folder" }).check();
  expect(await page.getByRole("radio", { name: "this folder" }).isChecked()).toBe(true);
  await page.getByRole("radio", { name: "a new worktree" }).check();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Message").waitFor();

  // The session menu names the branch and the worktree.
  const branch = (await page.locator("#session-menu .branch").textContent())!.replace(" · ", "");
  expect(branch).toMatch(/^qm\/[0-9a-f]{6}$/);
  const short = branch.slice(3);
  const path = join(box.home, "worktrees", `work-${short}`);
  expect(await page.locator("#session-menu .facts").textContent()).toContain(`in ${path}`);
  await page.getByRole("button", { name: "Session menu" }).click();
  expect(await page.locator("#worktree").textContent()).toContain(`Worktree ${path} on branch ${branch}, of ${box.work}`);
  expect(existsSync(path)).toBe(true);

  // Ended with nothing in it: its removal is offered, and done only on the click.
  await page.getByRole("button", { name: "End session" }).click();
  await page.getByRole("button", { name: "Yes" }).click();
  const remove = page.getByRole("button", { name: "Remove the worktree" });
  await remove.waitFor();
  expect(await page.locator("#worktree-offer").textContent()).toContain(`no commits on ${branch} and no uncommitted files`);
  expect(existsSync(path)).toBe(true);
  await remove.click();
  await page.locator("#worktree-offer", { hasText: `Removed the worktree ${path} and its branch ${branch}.` }).waitFor();
  expect(existsSync(path)).toBe(false);
  await post(`/api/sessions/${writer}/end`);
}, 60_000);

test("an ended worktree session with work left in it says what is left and keeps its worktree", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask", workIn: "worktree" });
  const { id, session } = (await started.json()) as any;
  await post(`/api/sessions/${id}/end`);
  writeFileSync(join(session.cwd, "b.txt"), "b\n");
  git(session.cwd, "add", "b.txt");
  git(session.cwd, "commit", "-q", "-m", "b");
  writeFileSync(join(session.cwd, "c.txt"), "c\n");

  await page.goto(core.open);
  await page.locator(`#sidebar [data-session="${id}"] a`).click();
  const offer = page.locator("#worktree-offer");
  await offer.waitFor();
  const branch = recordOf(id)[0].worktree.branch;
  expect(await offer.textContent()).toBe(`Its worktree ${session.cwd} is kept: 1 commit on ${branch}, 1 uncommitted file left in it.`);
  expect(await page.getByRole("button", { name: "Remove the worktree" }).count()).toBe(0);
  expect(await page.locator(".past-head .branch").textContent()).toBe(` · ${branch}`);
}, 60_000);
