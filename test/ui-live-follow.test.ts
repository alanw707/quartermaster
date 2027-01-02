import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * A goal started after a finished turn shows its work as a running turn of its own, newest at the bottom.
 * It used to join the finished turn before it: the work folded under that turn's "Worked" line and an
 * older reply, with the earlier turn's mark, stayed at the bottom under newer rows (0.5.21).
 */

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
  page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  await page.setViewportSize({ width: 1200, height: 700 });
});
afterEach(async () => {
  fake.release();
  await Bun.write(`${box.work}/go.txt`, "go");
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const bottomGap = () => page.locator("#live").evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);

const atBottom = () => page.waitForFunction(() => {
  const log = (globalThis as any).document.querySelector("#live");
  return log.scrollHeight - log.clientHeight - log.scrollTop <= 2;
}, undefined, { timeout: 5_000 }).catch(() => undefined);
const frames = () => page.evaluate(() => new Promise<void>(resolve =>
  (globalThis as any).requestAnimationFrame(() => (globalThis as any).requestAnimationFrame(() => (globalThis as any).requestAnimationFrame(() => resolve())))));

test("sending a steer jumps to latest once, then scrolling up still pauses following", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }) });
  expect(response.status).toBe(201);
  const { id } = await response.json() as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  const jump = page.getByRole("button", { name: /Jump to latest/ });
  const live = page.locator("#live");
  const readBack = async () => {
    await live.hover();
    await page.mouse.wheel(0, -500);
    await jump.waitFor();
  };
  const lines = Array.from({ length: 60 }, (_, i) => `Progress ${i}.\n\n`).join("");
  fake.script({ chunks: [lines, "Finished."], holdLast: true }, { chunks: ["Redirected."] });
  await composer.fill("Start");
  await composer.press("Enter");
  await live.getByText("Progress 59.").waitFor();
  await atBottom();
  await readBack();
  await composer.fill("Change direction");
  const queued = page.waitForResponse(r => r.url().endsWith(`/sessions/${id}/queue`));
  await composer.press("Control+Enter");
  expect((await queued).ok()).toBe(true);
  await jump.waitFor({ state: "hidden", timeout: 5000 });
  // Simulate the footer shrinking and growing before the browser dispatches its
  // clamped scroll. The wheel gesture before the steer must no longer count.
  await live.evaluate(el => {
    const foot = el.ownerDocument.querySelector(".live-foot") as typeof el;
    const display = foot.style.display;
    foot.style.display = "none";
    void el.scrollTop;
    foot.style.display = display;
  });
  // A steer adds its row and activity separately. Measure after the browser delivers
  // the resize notifications for that layout, before any further user input.
  await frames();
  expect(await bottomGap()).toBeLessThanOrEqual(2);
  await readBack();
  fake.release();
  await live.getByText("Redirected.").waitFor();
  expect(await bottomGap()).toBeGreaterThan(2);
}, 30000);

const jobs = [1, 2].map(n => ({ brief: `Review area ${n} independently.` }));

/** A finished first turn taller than the view, then a goal whose delegated workers are running and holding. */
async function goalWithRunningWorkers(after: { chunks: string[]; chunkDelayMs?: number }[] = []) {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const earlier = Array.from({ length: 40 }, (_, i) => `Earlier ${i}.\n\n`).join("");
  fake.script(
    { chunks: [earlier] },
    { chunks: ["Starting on the goal now."], toolUse: { id: "edit", name: "shell", input: { command: "Set-Content a.txt hi" } } },
    { chunks: [], toolUse: { id: "bg", name: "shell", input: { command: "while (-not (Test-Path 'go.txt')) { Start-Sleep -Milliseconds 100 }", timeout: 1 } } },
    { chunks: [], toolUse: { id: "team", name: "delegate", input: { jobs } } },
    ...jobs.map(job => ({ chunks: ["Reading", " more"], match: job.brief, holdLast: true })),
    ...after,
  );
  await page.goto(core.open);
  const created = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
  const { id } = await created.json() as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("hello");
  await input.press("Enter");
  await page.getByText("Earlier 39.").waitFor();
  await page.locator(".working-line.last").waitFor();

  await input.fill("goal: implement the next phase");
  await input.press("Enter");
  await page.getByText("running delegate").waitFor();
  await page.locator(".exchange-content > .turn").last().locator('.card[data-tool="delegate"] > details > summary').click();
}

test("a goal after a finished turn runs as its own turn, newest work at the bottom", async () => {
  await goalWithRunningWorkers();
  const last = page.locator(".exchange-content > .turn").last();
  // The goal's work is the running turn, shown as it comes: not folded under the earlier turn's Worked line.
  await last.locator(".delegate-workers .running").nth(1).waitFor();
  expect(await last.getAttribute("class")).toContain("running");
  expect(await last.getByText("Earlier 39.").count()).toBe(0);
  // The finished turn keeps its own last reply.
  await page.locator(".exchange-content > .turn", { hasText: "Earlier 39." }).waitFor();
  // Newest at the bottom: the delegate's rows come after the goal's first reply, and the view follows them.
  const reply = await last.getByText("Starting on the goal now.").boundingBox();
  const workers = await last.locator(".delegate-workers").boundingBox();
  expect(workers!.y).toBeGreaterThan(reply!.y);
  await atBottom();
  expect(await bottomGap()).toBeLessThanOrEqual(2);
}, 60_000);

test("the bottom shrinking and new content arriving in one frame does not stop following", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  fake.script({ chunks: [Array.from({ length: 40 }, (_, i) => `Earlier ${i}.\n\n`).join("")] }, { chunks: ["Second.", " more"], holdLast: true });
  await page.goto(core.open);
  const created = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
  const { id } = await created.json() as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("hello");
  await input.press("Enter");
  await page.getByText("Earlier 39.").waitFor();
  await page.locator(".working-line.last").waitFor();
  await input.fill("again");
  await input.press("Enter");
  await page.getByText("Second.").waitFor();
  await atBottom();
  // The browser clamps the scroll position when the bottom shrinks (a row closing) or the view grows for a moment
  // (a footer line changing in place), and sends a scroll event; on a busy machine new rows land before it is
  // dispatched. That scroll is not the developer's: following goes on.
  for (const clamp of (process.env.CLAMP ? [process.env.CLAMP] : ["content", "view"]) as ("content" | "view")[]) {
    const gap = await page.evaluate(async clamp => {
      const d = (globalThis as any).document;
      const live = d.querySelector("#live");
      const frames = () => new Promise(resolve => (globalThis as any).requestAnimationFrame(() => (globalThis as any).requestAnimationFrame(resolve)));
      const turn = d.querySelector(".exchange-content > .turn:last-child");
      const closing = d.createElement("div");
      closing.style.height = "400px";
      turn.append(closing);
      await frames();
      const foot = d.querySelector(".live-foot");
      if (clamp === "content") closing.style.height = "0px";
      else foot.style.display = "none";
      void live.scrollTop; // layout now: the position is clamped
      foot.style.display = "";
      const arriving = d.createElement("div");
      arriving.style.height = "320px";
      turn.append(arriving);
      await frames();
      await frames();
      return live.scrollHeight - live.clientHeight - live.scrollTop;
    }, clamp);
    expect(gap).toBeLessThanOrEqual(2);
    expect(await page.getByRole("button", { name: /Jump to latest/ }).count()).toBe(0);
  }
}, 60_000);

test("following survives a fold toggled mid-run, in-place row updates and a wheel up and back", async () => {
  await goalWithRunningWorkers([{ chunks: Array.from({ length: 30 }, (_, i) => `After ${i}.\n\n`), chunkDelayMs: 30 }]);
  const live = page.locator("#live");
  await atBottom();

  // Opening and closing the earlier turn's Worked fold, above the view, keeps the bottom in view.
  const fold = page.locator(".exchange-content > .turn", { hasText: "Earlier 39." }).locator("details.worked");
  for (const open of [true, false]) {
    await fold.evaluate((details: any, open) => { details.open = open; }, open);
    await frames();
    expect(await bottomGap()).toBeLessThanOrEqual(2);
  }

  // Workers' progress rows changing in place neither break following nor move the view.
  const relabel = (text: string) => page.locator(".delegate-workers").evaluate((list, text) => {
    for (const status of list.querySelectorAll(".team-status")) status.textContent = text;
  }, text);
  await relabel("Reading · " + "src/very-long-project-directory/".repeat(4));
  await frames();
  expect(await bottomGap()).toBeLessThanOrEqual(2);

  // Scrolled up to read: in-place updates leave the view where it is.
  await live.hover();
  await page.mouse.wheel(0, -300);
  await page.getByRole("button", { name: /Jump to latest/ }).waitFor();
  const reading = await live.evaluate(el => el.scrollTop);
  await relabel("Writing");
  await frames();
  expect(await live.evaluate(el => el.scrollTop)).toBe(reading);

  // Back at the bottom by wheel: new text that arrives is followed again.
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 200);
  await page.getByRole("button", { name: /Jump to latest/ }).waitFor({ state: "hidden" });
  fake.release();
  await live.getByText("After 29.").waitFor();
  await atBottom();
  expect(await bottomGap()).toBeLessThanOrEqual(2);
}, 60_000);
