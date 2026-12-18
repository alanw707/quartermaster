import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Verification in the app (milestone nine, ticket 05), driven in the installed Edge through
 * Playwright against the real `qm serve`: the footer's Verification line, the drawer's Checks
 * tab (verdict, command, duration, folded output, the baseline beside), a result made stale by
 * an edit, and the "Not verified" mark under the final reply of a turn that changed files.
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

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function openLive(permissionLevel: string): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as any).id;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();
  await page.locator(".session-actions").getByRole("button", { name: "Hand off" }).waitFor();
  return id;
}

const footLine = () => page.locator(".foot-line .verification-line");

test("the footer line and the Checks tab show a passing and a failing check beside their baseline; an edit makes them stale and marks the reply Not verified", async () => {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(
    join(box.work, ".quartermaster", "config.json"),
    JSON.stringify({
      checks: [
        // A turn that changed files is auto-verified at its end (runner.ts), which would make "stale" pass
        // under the test as soon as the checks finish. Once fixed.txt exists, the first check waits for
        // go.txt, so the stale results stay until the test has looked at them and lets the run go on.
        { name: "typecheck", command: "if ((Test-Path fixed.txt) -and -not (Test-Path go.txt)) { $n = 0; while (-not (Test-Path go.txt) -and $n -lt 600) { Start-Sleep -Milliseconds 100; $n++ } }; Write-Output 'no errors'; exit 0" },
        { name: "tests", command: "if (Test-Path fixed.txt) { Write-Output 'all passed'; exit 0 } else { Write-Output '1 failed'; exit 1 }" },
      ],
    }),
  );
  const id = await openLive("yolo");
  // No check has run: said quietly.
  await footLine().filter({ hasText: "Checks not run" }).waitFor();

  // Verify: open Checks and run checks manually from the drawer.
  await footLine().click();
  await page.locator("#drawer").getByRole("button", { name: "Run checks" }).click();
  await footLine().filter({ hasText: "1 of 2 checks pass · tests failed (already failing at start)" }).waitFor();
  expect(await footLine().getAttribute("class")).toContain("failing");

  // The line opens Checks (already open above)
  const drawer = page.locator("#drawer");
  expect(await drawer.locator("#analysis-view").inputValue()).toBe("checks");
  const tests = drawer.locator('.check-row[data-check="tests"]');
  const typecheck = drawer.locator('.check-row[data-check="typecheck"]');
  await tests.waitFor();
  expect(await drawer.locator(".checks-verdict").textContent()).toBe("Not verified: tests failed (already failing at start)");
  expect(await tests.locator(".check-outcome").textContent()).toBe("failed (already failing at start)");
  expect(await tests.locator(".check-command").textContent()).toContain("Test-Path fixed.txt");
  expect(await tests.locator(".check-took").textContent()).toMatch(/^\d+(\.\d)?s$/);
  expect(await tests.locator(".check-baseline").textContent()).toBe("Baseline: failed, exit 1 (the latest run)");
  expect(await typecheck.locator(".check-outcome").textContent()).toBe("passed");
  const output = tests.locator("details.check-output").first();
  expect(await output.getAttribute("open")).toBeNull();
  await output.locator("summary").click();
  await output.locator("pre", { hasText: "1 failed" }).waitFor();

  // A turn that fixes it: the results before the edit are stale, and its final reply is marked.
  fake.script(
    { chunks: ["Fixing it."], toolUse: { id: "toolu_fix", name: "write", input: { path: "fixed.txt", content: "fixed" } } },
    { chunks: ["Fixed, all tests pass now."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "fix the tests" })).status).toBe(202);
  await footLine().filter({ hasText: "Checks stale" }).waitFor();
  const mark = page.locator("#live .turn p.not-verified");
  await mark.filter({ hasText: "Not verified · typecheck stale; tests stale" }).waitFor();
  // Under the turn's final reply.
  expect(await mark.evaluate((element) => element.previousElementSibling?.textContent ?? "")).toContain("Fixed, all tests pass now.");
  await tests.locator(".check-outcome", { hasText: "stale" }).waitFor();
  const outcome = drawer.getByRole("region", {name:"Session outcome"});
  expect(await outcome.textContent()).toContain("Checks stale");
  expect(await outcome.getByRole("button", {name:"Review changes"}).isVisible()).toBe(true);
  await tests.getByRole("button", {name:"Session cost and usage"}).click();
  expect(await drawer.locator("#analysis-view").inputValue()).toBe("usage");
  await footLine().click();
  await tests.getByRole("button", {name:"Session diffs and restore previews"}).click();
  await drawer.getByRole("button", { name: "Restore file fixed.txt" }).waitFor({ timeout: 5000 });
  expect(await drawer.locator("#analysis-view").inputValue()).toBe("changes");
  await footLine().click();
  // Let the turn's auto-verify run; Run checks is enabled once it (and so the turn) has ended.
  writeFileSync(join(box.work, "go.txt"), "go");

  // Checked again: verified, and the mark goes.
  // From the tab itself (with the drawer open, the narrow head puts Session details over the head's Verify).
  await drawer.getByRole("button", { name: "Run checks" }).and(page.locator(":not([disabled])")).click();
  await footLine().filter({ hasText: /^Verified$/ }).waitFor();
  await mark.waitFor({ state: "detached" });
  await tests.locator(".check-outcome", { hasText: /^passed$/ }).waitFor();
  expect(await tests.locator(".check-baseline").textContent()).toBe("Baseline: failed, exit 1");
  // An expanded failure must not stay attached to a new passing result.
  expect(await output.locator("pre").textContent()).toContain("all passed");
  expect(await output.getAttribute("open")).toBeNull();
  // The baseline's own output, beside the latest's.
  expect(await tests.locator("details.check-output summary").allTextContents()).toEqual(["Output", "Baseline output"]);
}, 90_000);

test("a session with no checks shows no Verification line, and its changed turn is marked Not verified", async () => {
  fake.script(
    { chunks: ["Writing."], toolUse: { id: "toolu_w", name: "write", input: { path: "a.txt", content: "a" } } },
    { chunks: ["Done."] },
  );
  const id = await openLive("yolo");
  expect((await post(`/api/sessions/${id}/messages`, { text: "write a" })).status).toBe(202);
  await page.locator("#live .turn p.not-verified", { hasText: "Not verified · no checks configured" }).waitFor();
  expect(await footLine().count()).toBe(0);
  await page.locator("#drawer-toggle").click();
  await page.locator("#drawer").locator("#analysis-view").selectOption("checks");
  await page.locator("#drawer").getByText('No checks in this session. Name them under "checks" in .quartermaster/config.json').waitFor();
}, 60_000);

test("Checks loads a visual capture only when expanded and keeps its console evidence", async () => {
  let changed = false;
  const app = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => new Response(`<button onclick="this.textContent='Saved';console.warn('${changed ? "revised" : "fixture"} warning')">Save</button>${changed ? "<h2>Revised</h2>" : ""}`, {
      headers: { "content-type": "text/html" },
    }),
  });
  try {
    mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
    writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({
      checks: [{ name: "Save", kind: "visual", url: app.url.href, viewport: { width: 640, height: 480 },
        steps: [{ action: "click", selector: "button" }], expectText: "Saved" }],
    }));
    let loads = 0;
    page.on("request", req => { if (req.url().includes("/screenshot/")) loads++; });
    await openLive("yolo");
    await footLine().click();
    await page.locator("#drawer").getByRole("button", { name: "Run checks" }).click();
    const row = page.locator('#drawer .check-row[data-check="Save"]');
    const capture = row.getByText("Actual layout", { exact: true });
    await capture.waitFor({ timeout: 18000 });
    expect(await row.locator(".check-outcome").textContent()).toBe("passed");
    expect(loads).toBe(0);
    expect(await row.locator(".browser-evidence").textContent()).toContain("1 step completed");
    // Reopening the fold while the first large image is in flight must reuse that request.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/screenshot/*", async route => {
      await held;
      await route.continue();
    });
    try {
      const first = page.waitForRequest("**/screenshot/*");
      await capture.press("Enter");
      await first;
      await capture.press("Enter");
      await capture.press("Enter");
    } finally {
      release();
    }
    const image = row.getByRole("img", { name: "Actual layout" });
    await image.waitFor();
    expect(await image.evaluate(async img => {
      const shot = img as { decode(): Promise<void>; naturalWidth: number; naturalHeight: number };
      await shot.decode();
      return [shot.naturalWidth, shot.naturalHeight];
    })).toEqual([640, 480]);
    await capture.click();
    await capture.click();
    await row.locator("summary", { hasText: "Browser console" }).click();
    await row.locator("pre", { hasText: "fixture warning" }).waitFor();
    expect(loads).toBe(1);
    const oldImage = await image.getAttribute("src");
    changed = true;
    await page.locator("#drawer").getByRole("button", { name: "Run checks" }).click();
    await row.locator("pre", { hasText: "revised warning" }).waitFor({ state: "attached", timeout: 35000 });
    expect(await row.locator("details.capture").getAttribute("open")).toBeNull();
    expect(await row.locator("details.capture img").count()).toBe(0);
    expect(loads).toBe(1);
    await capture.press("Enter");
    await image.waitFor();
    expect(await image.getAttribute("src")).not.toBe(oldImage);
    expect(loads).toBe(2);
  } finally {
    app.stop(true);
  }
}, 45000);

test("a running project check survives a new snapshot and hands off to the verdict", async () => {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ checks: [
    { name: "First step", command: "'(pass) first'; exit 0", format: "bun" },
    { name: "Slow check", command: "while (-not (Test-Path 'finish.txt')) { Start-Sleep -Milliseconds 100 }; exit 1" },
  ] }));
  const id = await openLive("yolo");
  expect((await post(`/api/sessions/${id}/verify`)).status).toBe(202);
  const row = page.locator(".activity-task", { hasText: "Slow check" });
  await row.waitFor({ timeout: 7000 });
  const key = await row.getAttribute("data-task");
  expect(await row.innerText()).toContain("1 passed");
  await page.goto("about:blank");
  await page.goto(core!.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await row.waitFor({ timeout: 7000 });
  expect(await row.getAttribute("data-task")).toBe(key);
  expect(await row.innerText()).toContain("Check 2/2");
  await row.click();
  await page.getByRole("button", { name: /Slow check.*Open Checks/ }).click({ timeout: 4000 });
  expect(await page.locator("#analysis-view").inputValue()).toBe("checks");
  writeFileSync(join(box.work, "finish.txt"), "done");
  await row.waitFor({ state: "detached", timeout: 5000 });
  await footLine().filter({ hasText: /Slow check failed/i }).waitFor({ timeout: 4000 });
  expect(fake.requests).toHaveLength(0);
}, 30000);
