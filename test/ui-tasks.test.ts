import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The task list in the app (milestone five, ticket 07), driven in the
 * installed Edge through Playwright against the real `qm serve` with the fake
 * provider: the latest `tasks` call's list is pinned above the composer and
 * updates as calls arrive, collapses to its heading, is read back from the
 * record when the page is opened again, and shows in the call's tool card.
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
async function openLive(): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    // "ask": the task list never needs an answer.
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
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
const pinned = () => page.getByRole("region", { name: "Task list" });
const toggle = () => pinned().getByRole("button");

/** Wait until the pinned list reads `lines` ("status content"), in order. */
async function pinnedReads(lines: string[]) {
  for (const deadline = Date.now() + 5_000; ; await Bun.sleep(25)) {
    const shown = (await pinned().locator(".task").allTextContents()).map((text) => text.trim());
    if (JSON.stringify(shown) === JSON.stringify(lines)) return;
    if (Date.now() > deadline) expect(shown).toEqual(lines);
  }
}

test("the pinned list updates as tasks calls arrive, collapses, shows in the tool card, and is read back from the record", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_t1", name: "tasks", input: { items: PLAN } } },
    // Held after the first call, so the list can be seen while the turn runs.
    { chunks: ["Renaming ", "it."], holdLast: true, toolUse: { id: "toolu_t2", name: "tasks", input: { items: ALL_DONE } } },
    { chunks: ["All done."] },
  );
  const id = await openLive();
  // No list yet: nothing is pinned.
  expect(await pinned().count()).toBe(0);

  await composer().fill("rename the widget");
  await composer().press("Enter");
  await page.locator("#live").getByText("Renaming").waitFor();
  await pinnedReads(["done Find the widget", "in progress Rename it", "pending Run the tests"]);
  await expect(toggle().textContent()).resolves.toContain("1 of 3 done");
  // Never asked: no permission prompt came up for the call.
  expect(await page.locator(".prompt").count()).toBe(0);

  // The next call replaces the list.
  fake.release();
  await page.locator("#live").getByText("All done.").waitFor();
  await pinnedReads(["done Find the widget", "done Rename it", "done Run the tests"]);
  await expect(toggle().textContent()).resolves.toContain("3 of 3 done");

  // Collapsed, only the heading stays; expanded again, the list is back.
  await toggle().click();
  expect(await toggle().getAttribute("aria-expanded")).toBe("false");
  expect(await pinned().locator(".task").count()).toBe(0);
  await toggle().click();
  await pinnedReads(["done Find the widget", "done Rename it", "done Run the tests"]);

  // Each call's card shows the list it set.
  const cards = page.locator('#live .card[data-tool="tasks"]');
  expect(await cards.count()).toBe(2);
  expect((await cards.nth(0).locator(".task").allTextContents()).map((text) => text.trim())).toEqual([
    "done Find the widget",
    "in progress Rename it",
    "pending Run the tests",
  ]);
  expect(await cards.nth(0).locator(".subject").textContent()).toBe("1 of 3 done");

  // A page opened afresh reads the latest list from the record.
  await page.close();
  page = await browser.newPage();
  await page.goto(core!.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await composer().waitFor();
  await pinnedReads(["done Find the widget", "done Rename it", "done Run the tests"]);
});
