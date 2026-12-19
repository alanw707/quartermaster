import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Check evidence (#110), driven in the installed Edge through Playwright against the real `qm serve`:
 * from a failed check straight to the turn's diff, its restore preview and its requests; and a pass
 * made stale by a later edit, which must never read as a current pass.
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

function configure(checks: unknown[]): void {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ checks }));
}

async function openLive(): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as any).id;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();
  await page.locator(".session-actions").getByRole("button", { name: "Hand off" }).waitFor();
  return id;
}

const footLine = () => page.locator(".foot-line .verification-line");
const drawer = () => page.locator("#drawer");
const view = () => drawer().locator("#analysis-view");

test("a failed check opens its turn's diff, that turn's restore preview and its requests", async () => {
  configure([{ name: "tests", command: "if (Test-Path bug.txt) { Write-Output '1 failed'; exit 1 } else { Write-Output 'all passed'; exit 0 }" }]);
  const id = await openLive();
  await footLine().click();
  await drawer().getByRole("button", { name: "Run checks" }).click();
  await footLine().filter({ hasText: /^Verified$/ }).waitFor();

  // Turn 1 breaks the tests (auto-verified at its end); turn 2 changes nothing, so the Inspector's default open turn is not turn 1.
  fake.script(
    { chunks: ["Writing."], toolUse: { id: "toolu_bug", name: "write", input: { path: "bug.txt", content: "bug" } } },
    { chunks: ["Wrote it."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "write the bug" })).status).toBe(202);
  await footLine().filter({ hasText: "tests failed (new)" }).waitFor({ timeout: 15000 });
  expect(await footLine().getAttribute("class")).toContain("failing");
  fake.script({ chunks: ["Nothing to change."] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "anything else?" })).status).toBe(202);
  await page.locator("#live .turn", { hasText: "Nothing to change." }).waitFor();

  await footLine().click();
  const row = drawer().locator('.check-row[data-check="tests"]');
  await row.locator(".check-outcome", { hasText: "failed (new)" }).waitFor();
  const evidence = row.getByRole("group", { name: "Evidence for tests" });

  // The diff: the Changes tab, at turn 1.
  await evidence.getByRole("button", { name: "Diff of turn 1" }).click();
  expect(await view().inputValue()).toBe("changes");
  const turn = drawer().locator('.changes-turn[data-turn="1"]');
  await turn.waitFor();
  expect(await turn.getAttribute("aria-current")).toBe("true");
  expect(await turn.locator(".changes-file").getAttribute("data-path")).toBe("bug.txt");

  // The restore preview of that turn, opened directly; nothing is written until confirmed.
  await footLine().click();
  await evidence.getByRole("button", { name: "Restore preview of turn 1" }).click();
  expect(await view().inputValue()).toBe("changes");
  const preview = drawer().getByRole("region", { name: "Restore preview" });
  await preview.waitFor();
  expect(await preview.locator("h3").textContent()).toBe("Restore turn 1");
  await preview.getByRole("button", { name: "Cancel" }).click();
  await drawer().locator('.changes-turn[data-turn="1"]').waitFor();

  // The requests of that turn, in the Inspector, turn 1 open.
  await footLine().click();
  await evidence.getByRole("button", { name: "Requests of turn 1" }).click();
  expect(await view().inputValue()).toBe("inspector");
  const requests = drawer().locator("#requests details.turn", { has: page.locator(".turn-number", { hasText: /^Turn 1$/ }) });
  await requests.waitFor();
  expect(await requests.getAttribute("open")).not.toBeNull();

  // And the session's cost, as before.
  await footLine().click();
  await evidence.getByRole("button", { name: "Session cost and usage" }).click();
  expect(await view().inputValue()).toBe("usage");
}, 90_000);

test("not run, verified, stale and failed read apart; a pass made stale by an edit never reads as a current pass", async () => {
  // Once edited.txt exists, the check waits for go.txt, so the turn's auto-verify cannot replace the stale result before it is looked at.
  configure([{ name: "tests", command: "if ((Test-Path edited.txt) -and -not (Test-Path go.txt)) { $n = 0; while (-not (Test-Path go.txt) -and $n -lt 600) { Start-Sleep -Milliseconds 100; $n++ } }; if (Test-Path broken.txt) { Write-Output '1 failed'; exit 1 }; Write-Output 'all passed'; exit 0" }]);
  const id = await openLive();
  const row = drawer().locator('.check-row[data-check="tests"]');

  // Not run.
  await footLine().filter({ hasText: "Checks not run" }).waitFor();
  expect(await footLine().getAttribute("class")).toContain("not-run");
  await footLine().click();
  expect(await row.getAttribute("class")).toContain("skipped");
  expect(await row.locator(".check-outcome").textContent()).toBe("not run");

  // Verified.
  await drawer().getByRole("button", { name: "Run checks" }).click();
  await footLine().filter({ hasText: /^Verified$/ }).waitFor();
  expect(await footLine().getAttribute("class")).toContain("verified");
  await row.locator(".check-outcome", { hasText: /^passed$/ }).waitFor();
  expect(await row.locator(".check-stale").count()).toBe(0);

  // An edit after the pass: stale, everywhere.
  fake.script(
    { chunks: ["Editing."], toolUse: { id: "toolu_edit", name: "write", input: { path: "edited.txt", content: "edited" } } },
    { chunks: ["Edited, all tests pass."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "edit it" })).status).toBe(202);
  await footLine().filter({ hasText: "Checks stale" }).waitFor();
  const foot = await footLine().getAttribute("class");
  expect(foot).toContain("stale");
  expect(foot).not.toContain("verified");
  await page.locator("#live .turn p.not-verified", { hasText: "Not verified · tests stale" }).waitFor();
  await row.locator(".check-outcome", { hasText: /^stale$/ }).waitFor();
  expect(await row.getAttribute("class")).toContain("stale");
  expect(await row.getAttribute("class")).not.toContain("pass");
  // The dashed border renders: .check-row has a border to dash.
  expect(await page.evaluate(`getComputedStyle(document.querySelector('#drawer .check-row[data-check="tests"]')).borderTopStyle`)).toBe("dashed");
  expect(await drawer().locator(".checks-verdict").textContent()).toBe("Not verified: tests stale");
  // The old pass is told as of earlier files, and its output is labelled so.
  expect(await row.locator(".check-stale").textContent()).toBe("Last run on earlier files: passed. Turn 1 changed files since; run the checks again for a current result.");
  expect(await row.locator("details.check-output summary").first().textContent()).toBe("Output from earlier files");
  // Its evidence: the turn that made it stale.
  const evidence = row.getByRole("group", { name: "Evidence for tests" });
  expect(await evidence.getByRole("button", { name: "Diff of turn 1" }).isVisible()).toBe(true);

  // Let the auto-verify finish: current again, and the earlier-files labels go.
  writeFileSync(join(box.work, "go.txt"), "go");
  await footLine().filter({ hasText: /^Verified$/ }).waitFor({ timeout: 15000 });
  await row.locator(".check-outcome", { hasText: /^passed$/ }).waitFor();
  expect(await row.locator(".check-stale").count()).toBe(0);
  expect(await row.locator("details.check-output summary").first().textContent()).toBe("Output");

  // Failed: a turn that breaks it.
  fake.script(
    { chunks: ["Breaking."], toolUse: { id: "toolu_break", name: "write", input: { path: "broken.txt", content: "x" } } },
    { chunks: ["Broke it."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "break it" })).status).toBe(202);
  await footLine().filter({ hasText: "tests failed (new)" }).waitFor({ timeout: 15000 });
  expect(await footLine().getAttribute("class")).toContain("failing");
  await row.locator(".check-outcome", { hasText: "failed (new)" }).waitFor();
  expect(await row.locator(".check-stale").count()).toBe(0);
  expect(await row.getByRole("group", { name: "Evidence for tests" }).getByRole("button", { name: "Diff of turn 2" }).isVisible()).toBe(true);
}, 90_000);

test("a failure already there at start blames no turn: the row offers the session's diffs, not a turn's", async () => {
  configure([{ name: "tests", command: "Write-Output '1 failed'; exit 1" }]);
  const id = await openLive();
  await footLine().click();
  await drawer().getByRole("button", { name: "Run checks" }).click();
  await footLine().filter({ hasText: "tests failed (already failing at start)" }).waitFor();

  // Turn 1 changes an unrelated file; its auto-verify fails as before.
  fake.script(
    { chunks: ["Writing."], toolUse: { id: "toolu_note", name: "write", input: { path: "note.txt", content: "note" } } },
    { chunks: ["Wrote the note."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "write a note" })).status).toBe(202);
  await page.locator("#live .turn p.not-verified", { hasText: "Not verified · tests failed (already failing at start)" }).waitFor({ timeout: 15000 });

  await footLine().click();
  const row = drawer().locator('.check-row[data-check="tests"]');
  await row.locator(".check-outcome", { hasText: "failed (already failing at start)" }).waitFor();
  const evidence = row.getByRole("group", { name: "Evidence for tests" });
  await evidence.getByRole("button", { name: "Session diffs and restore previews" }).waitFor();
  expect(await evidence.getByRole("button", { name: /of turn/ }).count()).toBe(0);
  await evidence.getByRole("button", { name: "Session diffs and restore previews" }).click();
  expect(await view().inputValue()).toBe("changes");
  const turn = drawer().locator('.changes-turn[data-turn="1"]');
  await turn.waitFor();
  expect(await turn.getAttribute("aria-current")).toBeNull();
}, 60_000);
