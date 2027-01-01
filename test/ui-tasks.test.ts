import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The task list in the app (milestone five, ticket 07), driven in the
 * installed Edge through Playwright against the real `qm serve` with the fake
 * provider: each `tasks` call's card says how far along the list is and what
 * is being worked on. Only unfinished plans appear above the composer during a turn.
 *
 * `bun run test:ui` runs these with the other page tests.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const PLAN = [
  { content: "Find the widget", status: "done" },
  { content: "Rename it", status: "in_progress" },
  { content: "Run the tests", status: "pending" },
];
const ALL_DONE = PLAN.map((item) => ({ ...item, status: "done" }));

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

/** The core, the page on it, and a live session started through the API, open in its tab. */
async function openLive(permissionLevel = "ask"): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    // "ask": the task list never needs an answer.
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel }),
  });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as any).id;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();
  await composer().waitFor();
  return id;
}

const composer = () => page.getByLabel("Message");
const cards = () => page.locator('#live .card[data-tool="tasks"]');
const itemsOf = async (n: number) => (await cards().nth(n).locator(".task").allTextContents()).map((text) => text.trim());

test("the current plan expands above the composer and each completed snapshot remains under Worked", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_t1", name: "tasks", input: { items: PLAN } } },
    // Held after the first call, so the list can be seen while the turn runs.
    { chunks: ["Renaming ", "it."], holdLast: true, toolUse: { id: "toolu_t2", name: "tasks", input: { items: ALL_DONE } } },
    { chunks: ["All done."] },
  );
  const id = await openLive();

  await composer().fill("rename the widget");
  await composer().press("Enter");
  await page.locator("#live").getByText("Renaming").waitFor();
  const plan = page.locator(".pinned-plan");
  await plan.getByText("Plan · 1 of 3 done").waitFor();
  expect(await cards().count()).toBe(0);
  expect(await plan.locator(".task:visible").count()).toBe(0);
  await plan.locator("summary").press("Enter");
  expect(await plan.locator(".task:visible").allTextContents()).toEqual(["done Find the widget", "in progress Rename it", "pending Run the tests"]);
  const motion = () => plan.locator(".task-status").evaluateAll(dots => dots.map(dot => dot.ownerDocument.defaultView!.getComputedStyle(dot).animationName));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await motion()).toEqual(["none", "qm-pulse", "none"]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await motion()).toEqual(["none", "none", "none"]);
  expect(await page.locator(".prompt").count()).toBe(0);
  expect(await plan.evaluate(el => el.getBoundingClientRect().bottom <= el.ownerDocument.querySelector("#composer")!.getBoundingClientRect().top)).toBe(true);

  // The next call's card holds the list it set.
  fake.release();
  await page.locator("#live").getByText("All done.").waitFor();
  await page.locator("#live details.worked > summary").last().click();
  expect(await cards().count()).toBe(2);
  expect(await cards().nth(1).locator("summary .does").textContent()).toBe("3 of 3 done");
  // One line each: the list is a click away, and not in the page until then (milestone six).
  expect(await cards().nth(1).locator(".task").count()).toBe(0);
  await cards().nth(1).locator("summary").first().click();
  await cards().nth(1).locator(".task").first().waitFor();
  expect(await itemsOf(1)).toEqual(["done Find the widget", "done Rename it", "done Run the tests"]);

  // A page opened afresh reads the cards back from the record.
  await page.close();
  page = await browser.newPage();
  await page.goto(core!.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await composer().waitFor();
  expect(await page.locator(".pinned-plan").count()).toBe(0);
  await cards().nth(1).waitFor({ state: "attached" });
  await page.keyboard.press("Control+o");
  await cards().nth(1).locator(".task").first().waitFor({ state: "attached" });
  expect(await itemsOf(1)).toEqual(["done Find the widget", "done Rename it", "done Run the tests"]);
});

test("a completed plan disappears while the turn is still running", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "first", name: "tasks", input: { items: PLAN } } },
    { chunks: [], toolUse: { id: "last", name: "tasks", input: { items: ALL_DONE } } },
    { chunks: ["Wrapping up.", " Done."], holdLast: true },
  );
  await openLive();
  await composer().fill("rename the widget");
  await composer().press("Enter");
  await page.locator("#live .turn.running").getByText("Wrapping up.").waitFor();
  expect(await page.locator(".pinned-plan").count()).toBe(0);
  fake.release();
});

test("a running turn shows only the current plan after a progress update", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "first", name: "tasks", input: { items: PLAN } } },
    { chunks: ["Renamed it."], toolUse: { id: "second", name: "tasks", input: { items: [...ALL_DONE.slice(0, 2), { content: "Run the tests", status: "in_progress" }] } } },
    { chunks: ["Testing now.", " Done."], holdLast: true },
  );
  await openLive();
  await composer().fill("rename the widget");
  await composer().press("Enter");
  await page.locator("#live .turn.running").getByText("Testing now.").waitFor();
  expect(await cards().count()).toBe(0);
  expect(await page.locator(".live-foot .pinned-plan [aria-live]").allTextContents()).toEqual(["Plan · 2 of 3 done"]);
  expect(await page.locator(".pinned-plan .plan-current:visible").textContent()).toBe("Run the tests");
  fake.release();
  await page.locator("#live").getByText("Testing now. Done.").waitFor();
});

test("the plan and command share a compact surface, with recent output one click away", async () => {
  const items = [...PLAN, ...Array.from({ length: 9 }, () => ({ content: "LongStep".repeat(24), status: "pending" }))];
  fake.script(
    { chunks: [], toolUse: { id: "plan", name: "tasks", input: { items } } },
    { chunks: [], toolUse: { id: "start", name: "shell", input: {
      command: "while (-not (Test-Path 'finish.txt')) { 'progress'; Start-Sleep -Milliseconds 500 }", timeout: 1,
    } } },
    { chunks: [], toolUse: { id: "poll", name: "job", input: { id: 1, wait: 120 } } },
    { chunks: ["Finished."], holdLast: true },
  );
  await openLive("yolo");
  await composer().fill("run checks");
  await composer().press("Enter");
  const plan = page.locator(".pinned-plan");
  const activity = page.locator(".activity-card");
  await activity.filter({ hasText: "Waiting for command" }).waitFor();
  await composer().fill("keep my draft");
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme: width === 320 ? "dark" : "light" });
    const summary = plan.locator("summary");
    const arrow = () => summary.evaluate(el => {
      const view = el.ownerDocument.defaultView!;
      const style = view.getComputedStyle(el, "::before");
      return [style.content, style.borderRightStyle, view.getComputedStyle(el).listStyleType];
    });
    expect(await arrow()).toEqual(['""', "solid", "none"]);
    await summary.press("Enter");
    expect(await arrow()).toEqual(['""', "solid", "none"]);
    expect(await plan.locator("progress").count()).toBe(0);
    expect(await plan.locator(".in_progress").evaluate(el => Math.abs(el.getBoundingClientRect().top - el.parentElement!.parentElement!.getBoundingClientRect().top))).toBeLessThan(2);
    const bounds = await plan.evaluate(el => {
      const doc = el.ownerDocument;
      const box = el.getBoundingClientRect();
      const lane = doc.querySelector(".activity-lane")!.getBoundingClientRect();
      return [Math.abs(box.bottom - lane.top), Math.abs(box.width - lane.width), doc.documentElement.scrollWidth - doc.documentElement.clientWidth];
    });
    expect(bounds).toEqual([0, 0, 0]);
    expect(await plan.locator(".task").count()).toBe(items.length);
    await plan.locator("summary").click();
    expect(await plan.locator(".task:visible").count()).toBe(0);
    expect(await plan.locator(".plan-current").innerText()).toBe("Rename it");
  }
  await activity.getByRole("button", { name: /^Output:/ }).click();
  await page.locator(".job-command[open] .job-preview").filter({ hasText: "progress" }).waitFor({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await Bun.write(`${box.work}/finish.txt`, "done");
  await activity.waitFor({ state: "detached" });
  const processing = page.getByText("Processing results…", { exact: true });
  await processing.waitFor();
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      expect(await processing.evaluate(el => {
        const view = el.ownerDocument.defaultView!;
        return el.parentElement!.offsetHeight / parseFloat(view.getComputedStyle(el.ownerDocument.documentElement).fontSize);
      })).toBeLessThanOrEqual(2.1);
      if (process.env.QM_REVIEW_SHOT) await page.locator(".live-foot").screenshot({ path: `${process.env.QM_REVIEW_SHOT}/footer-${width}-${colorScheme}.png` });
    }
  }
  expect(await composer().inputValue()).toBe("keep my draft");
  fake.release();
}, 45_000);
