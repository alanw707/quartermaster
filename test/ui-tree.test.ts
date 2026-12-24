import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The Session Tree in the app (milestone ten, ticket 07), in the installed Edge through Playwright
 * against the real `qm serve`: a chief's workers nest under it in the sidebar, collapsed behind a
 * count that says while they run; the delegate card links to each worker's session and Inspector;
 * the Usage tab shows the tree's total by unit.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

let browser: Browser;
let page: Page;
let box: Sandbox;
let fake: FakeProvider;
let core: Served | undefined;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  box = sandbox();
  fake = startFakeProvider();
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

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("workers nest under their chief, collapsed, running while they run; the delegate card opens each worker and its Inspector; Usage shows the tree's total", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0", QM_NO_BROWSER: "1" });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  expect(response.status).toBe(201);
  const chief = ((await response.json()) as any).id as string;

  fake.script(
    { chunks: [], toolUse: { id: "call_ui", name: "delegate", input: { jobs: [{ brief: "UI-ONE: look at a." }, { brief: "UI-TWO: look at b." }] } } },
    // Held until both have arrived: the workers run, and the sidebar says so, meanwhile.
    { chunks: ["One ", "done."], match: "UI-ONE", holdLast: true, usage: { input: 2000, output: 100 } },
    { chunks: ["Two ", "done."], match: "UI-TWO", holdLast: true, usage: { input: 3000, output: 100 } },
    { chunks: ["Both reported."], usage: { input: 1000, output: 100 } },
  );
  expect((await post(`/api/sessions/${chief}/messages`, { text: "split it" })).status).toBeLessThan(300);

  const workersOf = page.locator(`#sidebar li.workers-of[data-chief="${chief}"]`);
  const count = workersOf.locator("summary");
  await count.getByText("2 workers, 2 running").waitFor();
  // Collapsed by default: the workers' items are there but not shown.
  expect(await workersOf.locator("details").getAttribute("open")).toBeNull();
  expect(await workersOf.locator(".session-item.worker").count()).toBe(2);
  expect(await workersOf.locator(".session-item.worker").first().isVisible()).toBe(false);
  // A direct search reveals a worker without changing the saved disclosure state.
  const searchWorker = page.locator("#find-session");
  await searchWorker.fill("UI-TWO");
  await workersOf.locator(".session-item.worker", { hasText: "UI-TWO" }).waitFor();
  expect(await workersOf.locator(".session-item.worker").count()).toBe(1);
  await searchWorker.fill("");
  expect(await workersOf.locator("details").getAttribute("open")).toBeNull();
  // The chief's item comes right before its workers, in the same list.
  expect(await page.evaluate(`document.querySelector('#sidebar li.workers-of[data-chief="${chief}"]').previousElementSibling.dataset.session`)).toBe(chief);

  await count.click();
  const workerItems = workersOf.locator(".session-item.worker");
  await workerItems.first().waitFor();
  expect(await workerItems.locator(".title").allTextContents()).toEqual(["UI-ONE: look at a.", "UI-TWO: look at b."]);
  expect(await workerItems.locator(".status").allTextContents()).toEqual(["running", "running"]);

  await page.locator(`#sidebar [data-session="${chief}"] a`).first().click();
  await page.locator(".team-strip").click({ timeout: 6000 });
  const team = page.locator(".team-map");
  await team.getByText("2 active").waitFor({ timeout: 5000 });
  await team.locator("q").filter({ hasText: "One" }).waitFor({ timeout: 5000 });
  expect(await team.locator("button.team-member").count()).toBe(2);
  if (process.env.QM_TEAM_SHOT) await page.locator("#drawer").screenshot({ path: process.env.QM_TEAM_SHOT });
  await team.locator("button.team-member").filter({ hasText: "UI-ONE" }).click();
  await page.locator(".worker-now").getByText("One", { exact: true }).waitFor({ timeout: 5000 });
  fake.release();
  await page.locator(".past-session #exchange").getByText("One done.", { exact: true }).waitFor({ timeout: 5000 });
  await count.getByText("2 workers", { exact: true }).waitFor();
  await workerItems.locator(".status", { hasText: "reported" }).nth(1).waitFor();
  const workers = [(await workerItems.nth(0).getAttribute("data-session"))!, (await workerItems.nth(1).getAttribute("data-session"))!];

  // Expand the delegation to inspect its workers.
  await page.locator(`#sidebar [data-session="${chief}"] a`).first().click();
  const card = page.locator('.tool.card[data-tool="delegate"]');
  await card.locator(".delegate-workers li").nth(1).waitFor({ state: "attached" });
  await page.locator("details.worked > summary").first().click();
  await card.locator(":scope > details > summary").click();
  await card.locator(".delegate-workers li").nth(1).waitFor();
  expect(await card.locator(".delegate-workers .worker-job").allTextContents()).toEqual(["Job 1", "Job 2"]);
  expect([await card.locator(".delegate-workers li").nth(0).getAttribute("data-worker"), await card.locator(".delegate-workers li").nth(1).getAttribute("data-worker")]).toEqual(workers);
  expect(await card.locator(".delegate-workers .worker-status").allTextContents()).toEqual(["reported", "reported"]);

  // Inspector: the worker's session, with the drawer open on its Inspector.
  await card.locator(`.delegate-workers li[data-worker="${workers[1]}"] .worker-inspector`).click();
  await page.locator(`h2[data-conversation="${workers[1]}"]`).waitFor();
  await page.locator("#drawer").waitFor();
  expect(await page.locator("#analysis-view").inputValue()).toBe("inspector");
  // The shown worker is marked current in the sidebar, its chief's workers open.
  expect(await page.locator(`#sidebar [data-session="${workers[1]}"]`).getAttribute("aria-current")).toBe("true");

  // Usage: the tree's total by unit, the same as `qm cost --tree` gives.
  await page.locator("#analysis-view").selectOption("usage");
  const total = page.locator("#tree-total");
  await total.waitFor();
  expect(await total.locator("h3").textContent()).toBe("Session Tree: the chief and 2 workers");
  await total.locator(".worker-cost-detail summary").click();
  expect(await total.locator("tbody tr").count()).toBe(3);
  const tree = await core.json(`/api/sessions/${chief}/tree`);
  expect(await total.locator(".tree-output").textContent()).toContain("200 workers");
  expect(await total.locator(".tree-totals li").allTextContents()).toEqual(tree.totals.map((t: any) => t.text));

  expect(await total.locator(".price-coverage summary").textContent()).toBe("4 priced replies");
  await total.locator(".price-coverage summary").click();
  expect(await total.locator(".price-coverage p").first().textContent()).toContain(tree.coverage.tokens.toLocaleString("en-US"));
  const original = page.viewportSize()!;
  for (const width of [360, 410, 768, 1400]) {
    await page.setViewportSize({ width, height: 800 });
    await total.scrollIntoViewIfNeeded();
    if (width === 410 && process.env.QM_TREE_SHOT) await page.locator("#drawer").screenshot({ path: process.env.QM_TREE_SHOT });
    expect(await total.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(await total.locator("td").evaluateAll((cells) => cells.every((c) => c.clientWidth > 0 && c.scrollWidth <= c.clientWidth + 1))).toBe(true);
  }
  await page.setViewportSize(original);
  // Open worker: the other worker's past-session view.
  await page.locator(`#sidebar [data-session="${chief}"] a`).first().click();
  await card.locator(".delegate-workers li").nth(1).waitFor({ state: "attached" });
  await page.locator("details.worked > summary").first().click();
  await card.locator(":scope > details > summary").click();
  await card.locator(`.delegate-workers li[data-worker="${workers[0]}"] .worker-open`).click();
  await page.locator(`h2[data-conversation="${workers[0]}"]`).waitFor();
}, 60_000);

test("the running delegate beacon stays centered on Job 1 when the inline row wraps", async () => {
  writeFileSync(join(box.work, "note.txt"), "A sandbox note\n");
  fake.script(
    { chunks: [], toolUse: { id: "call_beacon", name: "delegate", input: { jobs: [{ brief: "BEACON: read note.txt." }] } } },
    { chunks: [], match: "BEACON", toolUse: { id: "read_note", name: "read", input: { path: "note.txt" } } },
    { chunks: ["Worker report."], match: "BEACON", holdLast: true },
    { chunks: ["Reviewed."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0", QM_NO_BROWSER: "1" });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(core.open);
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  expect(started.status).toBe(201);
  const { id } = await started.json() as { id: string };
  await page.locator(`#sidebar [data-session="${id}"] a`).first().click();
  await page.locator("#composer textarea").waitFor();
  expect((await post(`/api/sessions/${id}/messages`, { text: "delegate the read" })).status).toBe(202);

  const row = page.locator('.tool.card[data-tool="delegate"] .delegate-workers .worker.running');
  await page.locator('.card[data-tool="delegate"] > details > summary').click();
  await row.getByText("Reviewing results", { exact: true }).waitFor();
  const beacon = row.locator(".beacon");
  const animationName = () => page.evaluate(`getComputedStyle(document.querySelector('.delegate-workers .beacon path')).animationName`);
  expect(await beacon.getAttribute("aria-hidden")).toBe("true");
  expect(await animationName()).toBe("team-wave");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await animationName()).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  const centerY = ({ y, height }: { y: number; height: number }) => y + height / 2;
  for (const { width, wraps } of [{ width: 1400, wraps: false }, { width: 410, wraps: true }]) {
    await page.setViewportSize({ width, height: 900 });
    const circle = (await beacon.locator("circle").boundingBox())!;
    const job = (await row.locator(".worker-job").boundingBox())!;
    const cancel = (await row.getByRole("button", { name: "Cancel" }).boundingBox())!;
    expect(centerY(cancel) - centerY(job) > job.height).toBe(wraps);
    expect(Math.abs(centerY(circle) - centerY(job)), `beacon center at viewport width ${width}px`).toBeLessThan(2);
    // The full animation viewport stays inside the row after the visual offset.
    const icon = (await beacon.boundingBox())!;
    const bounds = (await row.boundingBox())!;
    expect(icon.y).toBeGreaterThanOrEqual(bounds.y);
    expect(icon.y + icon.height).toBeLessThanOrEqual(bounds.y + bounds.height);
  }
  fake.release();
  await page.getByText("Reviewed.", { exact: true }).waitFor();
}, 30_000);
