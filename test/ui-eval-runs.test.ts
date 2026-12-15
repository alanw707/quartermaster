import { openSettingsPage } from "./settings-navigation.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { twoRuns } from "./eval-fixture.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Evaluation runs under Suggestions (milestone nine, ticket 08), in the
 * installed Edge through Playwright against the real `qm serve`: two real runs
 * on the fake provider listed with their outcomes; one opens its trials; two
 * chosen open their comparison, rendered, whose trial links open the session.
 *
 * `bun run test:ui` runs these with the other page tests.
 */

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
  page = await browser.newPage();
});

afterEach(async () => {
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

test("with no runs, the section says how to make one", async () => {
  core = await serve(box);
  await page.goto(core.open);
  await openSettingsPage(page, "Suggestions");
  const section = page.locator("#eval-runs");
  await section.getByRole("heading", { name: "Evaluation runs" }).waitFor();
  await section.getByText("No evaluation runs yet").waitFor();
  expect(await section.textContent()).toContain(join(box.home, "evals", "runs"));
}, 30_000);

test("runs are listed with label, model, date and outcomes; one opens its trials; two chosen open their comparison", async () => {
  const runs = await twoRuns(fake, join(box.work, ".."), box.home, box.agents);
  core = await serve(box);
  await page.goto(core.open);
  await openSettingsPage(page, "Suggestions");
  const section = page.locator("#eval-runs");
  const items = section.locator("li.eval-run");
  await items.first().waitFor();
  expect(await items.count()).toBe(2);
  // Newest first, each with its model and outcome counts.
  const candidate = section.locator(`li.eval-run[data-run="${runs.candidate.run.id}"]`);
  const baseline = section.locator(`li.eval-run[data-run="${runs.baseline.run.id}"]`);
  expect(await items.first().getAttribute("data-run")).toBe(runs.candidate.run.id);
  expect(await candidate.textContent()).toContain("anthropic/claude-sonnet-4-5");
  expect(await candidate.locator(".eval-outcomes").textContent()).toBe("3 completed");
  expect(await baseline.locator(".eval-outcomes").textContent()).toBe("2 completed, 1 false claim");

  // A run opens its summary: each trial's outcome and why, and its session.
  await baseline.getByRole("link", { name: "baseline" }).click();
  const summary = section.locator(".eval-summary");
  await summary.waitFor();
  expect(await summary.textContent()).toContain(runs.baseline.path);
  const claim = runs.baseline.run.trials[1]!;
  expect(await summary.locator(".eval-trials li").nth(1).textContent()).toContain("2-claims #1: false claim (the model ended its turn, not verified");
  await summary.locator(`a[data-session-link="${claim.sessionId!}"]`).waitFor();

  // Compare waits for two runs chosen.
  const compare = section.getByRole("button", { name: "Compare", exact: true });
  expect(await compare.isDisabled()).toBe(true);
  await section.getByLabel("Choose candidate").check();
  expect(await compare.isDisabled()).toBe(true);
  await section.getByLabel("Choose baseline").check();
  await compare.click();

  // The comparison's Markdown, rendered: the older run is the baseline.
  const shown = section.locator(".eval-compare .markdown");
  await shown.locator("h1").waitFor();
  expect(await shown.locator("h1").textContent()).toBe("Evaluation comparison: baseline → candidate");
  const rate = shown.locator("tr", { hasText: "Completion rate" }).first();
  expect(await rate.locator("td").allTextContents()).toEqual(["Completion rate", "1 of 2 (50%)", "2 of 2 (100%)", "+50 points"]);
  expect(await shown.locator("h3", { hasText: "3-changes" }).textContent()).toBe("3-changes (task changed)");

  // A trial's link opens its session in this window.
  const link = shown.locator(`a[href="#session/${claim.sessionId!}"]`);
  expect(await link.textContent()).toBe("Open conversation");
  await link.click();
  await page.locator(`h2[data-conversation="${claim.sessionId}"]`).waitFor();
  expect(page.url()).not.toContain("#session/");
}, 120_000);
