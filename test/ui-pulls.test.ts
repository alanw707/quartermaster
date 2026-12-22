import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import type { PullView } from "../src/serve/pulls-api.ts";
import { nextLook, pullWords } from "../ui/state/pull-words.ts";
import { checkRun, fakeGitHub } from "./fake-gh.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/** Pull requests in the app (ADR-0036), in the installed Edge against the real `qm serve`, with a stand-in for `gh`. */

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeAll(async () => { browser = await chromium.launch({ channel: "msedge" }); });
afterAll(async () => { await browser.close(); });
beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
});
afterEach(async () => {
  await page.close();
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const shot = async (name: string) => { if (process.env.QM_SHOTS) await page.screenshot({ path: join(process.env.QM_SHOTS, `${name}.png`) }); };

test("a pull request is opened from the footer, its failing check handed to the model, and the fix pushed", async () => {
  const hub = fakeGitHub(box);
  writeFileSync(join(box.work, "a.txt"), "not the session's\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_SUGGESTIONS: "0", ...hub.env });
  const post = (path: string, body: unknown) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const write = (id: string, content: string) => ({ chunks: [], toolUse: { id, name: "write", input: { path: "one.txt", content } } });
  fake.script(write("w1", "one\n"), { chunks: ["Added **one.txt**."] });
  const { id } = (await (await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" })).json()) as any;
  await page.goto(core.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.getByLabel("Message").fill("Add the first file");
  await page.keyboard.press("Enter");

  await page.locator(".live-foot").getByRole("button", { name: "Open pull request" }).click();
  const section = page.getByRole("region", { name: "Pull request" });
  const title = section.getByLabel("Title");
  await title.waitFor();
  expect(await title.inputValue()).toBe("Add the first file");
  await page.locator("input:focus").and(title).waitFor();
  expect(await section.getByLabel("Description").inputValue()).toBe("Added **one.txt**.");
  expect(await section.getByRole("checkbox", { name: "one.txt" }).isChecked()).toBe(true);
  expect(await section.getByRole("checkbox", { name: "a.txt" }).isChecked()).toBe(false);
  await shot("form");
  await section.getByRole("button", { name: "Open pull request" }).click();
  await section.getByRole("link", { name: "#12 Add the first file" }).waitFor();
  const branch = hub.git("branch", "--show-current");
  expect(hub.git("log", "-1", "--format=%s", `origin/${branch}`)).toBe("Add the first file");
  expect(hub.git("status", "--porcelain")).toBe("M a.txt");

  // The checks came in while the page was away.
  hub.set({ pull: { ...hub.read().pull, statusCheckRollup: [checkRun("test", "FAILURE"), checkRun("lint", "SUCCESS")] }, log: "test\tRun\t2026-12-22T10:00:01.0Z ##[error]expected two\n" });
  await page.evaluate(`dispatchEvent(new Event("focus"))`);
  const line = page.locator(".live-foot").getByRole("button", { name: "PR #12 · 1 check failing" });
  await line.waitFor();
  await shot("failing");

  fake.script(write("w2", "two\n"), { chunks: ["Fixed it."] });
  await page.getByLabel("Message").fill("a draft of mine");
  await section.getByRole("button", { name: "Fix the failing check" }).click();
  await page.locator("#live").getByText("Fixed it.", { exact: true }).waitFor();
  expect(JSON.stringify(fake.requests.at(-1))).toContain("expected two");
  expect(await page.getByLabel("Message").inputValue()).toBe("a draft of mine");

  await page.locator(".live-foot").getByRole("button", { name: "PR #12 · Changes to push" }).waitFor();
  await section.getByRole("button", { name: "Push changes" }).click();
  await section.getByLabel("What changed").fill("Say two");
  await shot("push");
  await page.setViewportSize({ width: 375, height: 700 });
  await shot("narrow");
  await page.setViewportSize({ width: 1280, height: 800 });
  await section.getByRole("button", { name: "Push", exact: true }).click();
  await eventually("the push", () => hub.git("log", "-1", "--format=%s", `origin/${branch}`) === "Say two");
  await line.waitFor();
}, 90_000);

test("away from GitHub nothing is offered", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_SUGGESTIONS: "0", QM_GH_COMMAND: JSON.stringify(["no-such-program"]) });
  Bun.spawnSync(["git", "init", "-q", box.work]);
  fake.script({ chunks: [], toolUse: { id: "w1", name: "write", input: { path: "one.txt", content: "one\n" } } }, { chunks: ["Done."] });
  const started = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" }) });
  const { id } = (await started.json()) as any;
  await page.goto(core.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.getByLabel("Message").fill("go");
  const read = page.waitForResponse(async (response) => response.url().endsWith("/pull") && !(await response.json()).github);
  await page.keyboard.press("Enter");
  await page.locator("#live").getByText("Done.", { exact: true }).waitFor();
  await read;
  expect(await page.getByRole("button", { name: "Open pull request" }).count()).toBe(0);
}, 60_000);

test("the footer says the one thing that matters, and looks again only while it can change", () => {
  const view = (change: object = {}, checks: string[] = []): PullView => ({ github: true, waiting: { files: 0, commits: 0 },
    pull: { number: 1, url: "", title: "", state: "open", draft: false, conflicts: false, base: "main", checks: checks.map((state, n) => ({ name: `c${n}`, state: state as "passed" })), ...change } });
  expect(pullWords({ github: true })).toBeUndefined();
  expect(pullWords(view())).toEqual({ words: "", next: "", failing: false });
  expect(pullWords(view({}, ["passed", "skipped"]))!.words).toBe("Checks pass");
  expect(pullWords(view({}, ["passed", "running"]))!.words).toBe("Checks running");
  expect(pullWords(view({}, ["failed", "failed", "running"]))).toEqual({ words: "2 checks failing", next: "2 checks failing", failing: true });
  expect(pullWords(view({ draft: true, conflicts: true }))).toEqual({ words: "Draft · Conflicts with main", next: "Conflicts with main", failing: true });
  expect(pullWords(view({ state: "merged" }, ["failed"]))).toEqual({ words: "Merged", next: "Merged", failing: false });
  expect(pullWords({ ...view({}, ["failed"]), waiting: { files: 1, commits: 0 } })).toEqual({ words: "1 check failing · Changes to push", next: "Changes to push", failing: true });
  expect([nextLook(undefined), nextLook(view({ state: "merged" })), nextLook(view()), nextLook(view({}, ["running"]))]).toEqual([undefined, undefined, 60_000, 20_000]);
});
