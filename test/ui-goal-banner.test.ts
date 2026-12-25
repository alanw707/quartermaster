import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

import { blankPlan, runStatus } from "../src/studio.ts";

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

/** The core, the page on it, and a live session started through the API, open in its tab. */
async function openLive(permissionLevel = "allow-edits"): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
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


const composer = () => page.getByRole("textbox", { name: "Message", exact: true });

/** Type a message and press the key that sends or queues it. */
async function enter(text: string) {
  await composer().click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
}

test("elapsed time and request count do not exhaust a goal budget", () => {
  const plan = { ...blankPlan("goal"), minutes: 90, requests: 300 };
  const goal = { id: "test", plan, stage: 0, attempt: 3, used: 181, elapsed: 5400572, status: "blocked" as const, note: "" };
  expect(runStatus({ ...goal, limitReached: true })).toBe("Ready to retry");
  expect(runStatus({ ...goal, note: "BLOCKED: need input" })).toBe("Awaiting your answer");
  expect(runStatus({ ...goal, blockReason: "rounds", note: "Reworded" })).toBe("Ready to retry");
  expect(runStatus({ ...goal, blockReason: "other", note: "Round limit reached." })).toBe("Blocked");
});

test("a goal limit is not a generic blocker", async () => {
  fake.script({ chunks: ["Work finished."] });
  const id = await openLive();
  const plan = { ...blankPlan("goal"), request: "Check the menu", criteria: "Works", tokenLimit: 15 };
  const start = await core!.api(`/api/sessions/${id}/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start", plan }) });
  expect(start.status).toBe(202);
  const bar = page.locator('.run-bar[data-status="blocked"]');
  await bar.waitFor();
  expect(await bar.locator("strong").textContent()).toBe("Token budget reached");
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await bar.evaluate(node => node.scrollWidth <= node.clientWidth && node.clientHeight < 110)).toBe(true);
}, 30000);

test("removing a blocked goal stops only its command and stays removed after reload", async () => {
  const command = (id: string) => ({ chunks: [], toolUse: { id, name: "shell", input: {
    command: `while (-not (Test-Path '${id}.txt')) { Start-Sleep -Milliseconds 100 }`, timeout: 1,
  } } });
  fake.script(command("other"), { chunks: ["Other started."] }, command("goalJob"),
    { chunks: ["BLOCKED: waiting for review"] }, { chunks: ["Review approved."] });
  const id = await openLive("yolo");
  await enter("start unrelated command");
  await page.locator(".working-line.last").waitFor();
  await enter("goal: finish review");
  const bar = page.locator('.run-bar[data-status="blocked"]');
  await bar.waitFor();
  await enter("check review status");
  await page.getByText("Review approved.", { exact: true }).waitFor();
  await bar.getByRole("button", { name: "Remove goal" }).click({ timeout: 3000 });
  await page.locator(".run-bar").waitFor({ state: "detached", timeout: 8000 });
  expect((await core!.json(`/api/sessions/${id}/run`)).desktopRun.status).toBe("stopped");
  await page.goto(core!.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(".activity-card").filter({ hasText: "1 active" }).filter({ hasText: "other.txt" }).waitFor();
  expect(await page.locator(".run-bar").count()).toBe(0);
  await Bun.write(`${box.work}/other.txt`, "done");
  expect(fake.requests).toHaveLength(5);
}, 40000);

test("Stop goal cancels a delegated worker from the banner", async () => {
  fake.script({ chunks: [], toolUse: { id: "review", name: "delegate", input: { jobs: [{ brief: "Review the menu" }] } } },
    { chunks: ["Inspecting ", "menu."], holdLast: true });
  const id = await openLive();
  await enter("goal: review the menu");
  await page.locator(".activity-card").getByText(/Writing/).waitFor();
  // The panel names the action as the banner does, and says the round once.
  await page.locator(".run-bar").getByRole("button", { name: "Progress" }).click();
  const panel = page.getByRole("dialog", { name: "Progress" });
  await panel.getByRole("button", { name: "Stop goal" }).waitFor();
  expect((await panel.innerText()).match(/round 1/gi)).toHaveLength(1);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await page.locator(".run-bar").getByRole("button", { name: "Stop goal" }).click({ timeout: 3000 });
  await page.locator(".run-bar, .activity-card").first().waitFor({ state: "detached", timeout: 8000 });
  expect((await core!.json(`/api/sessions/${id}/run`)).desktopRun.status).toBe("stopped");
}, 30000);

test("Enter answers the goal question and resumes without Retry", async () => {
  fake.script({ chunks: ["BLOCKED: Which phases?"] }, { chunks: ["Implemented."] },
    { chunks: [JSON.stringify({ verdict: "met", evidence: ["All phases checked."] })] });
  const id = await openLive();
  await enter("goal: implement next phase");
  await page.locator('.run-bar[data-status="blocked"]').waitFor();
  // The mark is for Quartermaster; the reader gets the question alone.
  expect(await page.locator('.item.reply').last().innerText()).not.toContain("BLOCKED");
  await composer().fill("All three phases");
  await page.getByRole("button", { name: "Answer & resume" }).waitFor();
  await composer().press("Enter");
  await page.locator('.run-bar[data-status="complete"]').waitFor();
  expect((await core!.json(`/api/sessions/${id}/run`)).desktopRun).toMatchObject({ attempt: 1, used: 3 });
  expect(fake.requests).toHaveLength(3);
}, 30000);

test("Answer & resume delivers the current decision even when the question triggered a handoff", async () => {
  fake.script({ chunks: ["BLOCKED: DECISION: Which phases?"], usage: { input: 111_000, output: 100 } },
    { chunks: ["Implemented."] }, { chunks: [JSON.stringify({ verdict: "met", evidence: ["Checked."] })] });
  const id = await openLive();
  await enter("goal: implement next phase");
  await page.getByText("Awaiting your answer", { exact: true }).first().waitFor();
  await composer().fill("All three phases");
  const sent = page.waitForResponse(response => response.url().endsWith(`/sessions/${id}/messages`));
  await page.getByRole("button", { name: "Answer & resume" }).click();
  const response = await sent;
  expect(response.ok(), await response.text()).toBe(true);
  await page.locator('.run-bar[data-status="complete"]').waitFor();
  expect(JSON.stringify(fake.requests[1]!.json)).toContain("All three phases");
  expect((await core!.json(`/api/sessions/${id}/run`)).desktopRun).toMatchObject({ attempt: 1, used: 3 });
  expect(fake.requests).toHaveLength(3);
}, 30000);

test("Retry can be queued during a side reply to a blocked goal", async () => {
  fake.script({ chunks: ["BLOCKED: External service offline."] }, { chunks: ["Side reply", " done"], holdLast: true },
    { chunks: ["Completed."] }, { chunks: [JSON.stringify({ verdict: "met", evidence: ["All checked."] })] });
  const id = await openLive();
  await enter("goal: implement next phase");
  const bar = page.locator('.run-bar[data-status="blocked"]');
  await bar.waitFor();
  await enter("Check service status");
  await page.getByText("Side reply", { exact: false }).first().waitFor({ timeout: 4000 });
  await bar.getByRole("button", { name: "Progress" }).click();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  expect(await retry.isEnabled()).toBe(true);
  await retry.click();
  await page.getByRole("button", { name: "Cancel resume" }).waitFor({ timeout: 3000 });
  expect(fake.requests).toHaveLength(2);
  fake.release();
  await page.locator('.run-bar[data-status="complete"]').waitFor({ state: "attached", timeout: 5000 });
  expect((await core!.json(`/api/sessions/${id}/run`)).desktopRun).toMatchObject({ used: 3, attempt: 2 });
  expect(fake.requests).toHaveLength(4);
}, 30000);

test("a slash-prefixed path is labelled as an answer, not a command or a side message", async () => {
  fake.script({ chunks: ["BLOCKED: Please choose a path."] }, { chunks: ["Implemented."] },
    { chunks: [JSON.stringify({ verdict: "met", evidence: ["Checked."] })] });
  await openLive();
  await enter("goal: choose the path");
  await page.locator('.run-bar[data-status="blocked"]').waitFor();
  await composer().fill("/verify");
  expect(await page.locator("#composer button[type=submit]").innerText()).toBe("Send");
  await composer().fill("/usr/bin is gone");
  await page.getByRole("button", { name: "Answer & resume" }).waitFor();
  await composer().press("Enter");
  await page.locator('.run-bar[data-status="complete"]').waitFor();
  expect(fake.requests).toHaveLength(3);
}, 30000);
