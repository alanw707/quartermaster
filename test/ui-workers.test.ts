import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { readEvents } from "../src/record.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Writing workers in the app (milestone ten, tickets 03 and 05), driven in the installed Edge through
 * Playwright against the real `qm serve`: a worker's permission prompt shows in its chief's Exchange,
 * labelled "Worker 1 asks:", and is answered there; a running worker is cancelled from the delegate card.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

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

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  page = await browser.newPage();
});

afterEach(async () => {
  fake.release();
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

function git(...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", box.work, ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

test("a worker's prompt is asked in the chief's Exchange, labelled, and answered there; Cancel stops a running worker and keeps its record", async () => {
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(box.work, "app.txt"), "one\n");
  git("add", ".");
  git("commit", "-q", "-m", "start");
  fake.script(
    {
      chunks: [],
      toolUse: { id: "call_ui", name: "delegate", input: { jobs: [{ brief: "JOB-UI-ONE: write one.txt.", access: "write" }, { brief: "JOB-UI-TWO: think long.", access: "write" }] } },
    },
    { chunks: [], toolUse: { id: "ui_w", name: "write", input: { path: "one.txt", content: "1\n" } }, match: "JOB-UI-ONE" },
    { chunks: ["Thinking ", "for a long time"], match: "JOB-UI-TWO", holdLast: true },
    { chunks: ["Wrote one.txt."], match: "JOB-UI-ONE" },
    { chunks: ["Worker one reported; worker two was cancelled."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const started = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
  });
  expect(started.status).toBe(201);
  const id = ((await started.json()) as any).id as string;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();
  await page.locator("#composer textarea").waitFor();
  const sent = await core.api(`/api/sessions/${id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "split it" }) });
  expect(sent.status).toBe(202);

  // Worker 1's write is asked about in the chief's Exchange, labelled with the worker.
  const prompt = page.locator(".item.prompt.from-worker");
  await prompt.locator(".worker-asks", { hasText: "Worker 1 asks:" }).waitFor();
  await item.locator(".status", { hasText: "waiting for permission" }).waitFor();
  const project = page.locator(`#sidebar details.folder:has([data-session="${id}"])`);
  const heading = project.locator(":scope > summary");
  await heading.click();
  expect(await heading.locator(".project-attention:visible").innerText()).toContain("1");
  await heading.click();
  expect(await prompt.getAttribute("data-tool")).toBe("write");
  const allow = prompt.getByRole("button", { name: "Allow", exact: true });
  expect(await allow.getAttribute("aria-description")).toContain("Worker 1 asks. Permission needed to write one.txt");
  await allow.click();
  await item.locator(".status", { hasText: "running" }).waitFor();
  const activity = page.locator(".activity-card");
  await activity.waitFor();
  const activityWidth = await activity.evaluate((node) => (node as any).getBoundingClientRect().width);
  const contentWidth = await page.locator(".exchange-content").evaluate((node) => (node as any).getBoundingClientRect().width);
  expect(Math.abs(activityWidth - contentWidth)).toBeLessThan(32);

  // Under the delegate card: both workers; worker 1 reports, worker 2 runs until cancelled.
  await page.locator('.card[data-tool="delegate"] > details > summary').click();
  const rows = page.locator(".delegate-workers .worker");
  await page.locator(".delegate-workers .worker.reported", { hasText: "Job 1" }).waitFor();
  const second = page.locator(".delegate-workers .worker", { hasText: "Job 2" });
  // Worker 1 can report before worker 2, whose worktree is made after it, has a row.
  await second.waitFor();
  expect(await rows.count()).toBe(2);
  await second.getByRole("button", { name: "Cancel" }).click();
  // Once the delegate call returns, its turn folds away: the row is in the page, if not shown.
  await page.locator(".delegate-workers .worker.cancelled", { hasText: "Job 2" }).waitFor({ state: "attached" });
  expect(await second.getByRole("button", { name: "Cancel" }).count()).toBe(0);
  await page.locator("#live").getByText("Worker one reported; worker two was cancelled.").waitFor();
  await activity.waitFor({ state: "detached" });

  // Worker 1 wrote in its worktree, not in the chief's folder; worker 2's record is kept, ended cancelled.
  expect(existsSync(join(box.work, "one.txt"))).toBe(false);
  const sessions = join(box.home, "sessions");
  const records = readdirSync(sessions).filter((f) => f.endsWith(".jsonl")).map((f) => readEvents(join(sessions, f)));
  const workers = records.filter((events) => events.find((e) => e.type === "started_from")?.kind === "brief");
  expect(workers).toHaveLength(2);
  const cancelled = workers.find((events) => events[1]!.job === 2)!;
  expect(cancelled.at(-1)).toMatchObject({ type: "session_end", reason: "cancelled" });
  const path = (cancelled.find((e) => e.type === "session_start")!.worktree as { path: string }).path;
  expect(existsSync(path)).toBe(true);
  // A worker no longer running cannot be cancelled: 404.
  const again = await core.api(`/api/sessions/${id}/workers/${String(cancelled[0]!.sessionId)}/cancel`, { method: "POST" });
  expect(again.status).toBe(404);
}, 60_000);
