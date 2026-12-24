import { openSettingsPage } from "./settings-navigation.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * A running session's Exchange follows the bottom: a long reply streaming in is followed, and a developer who scrolled
 * up to read is left where they are. Driven in the installed Edge through
 * Playwright against the real `qm serve` and the fake provider.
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
  await page.setViewportSize({ width: 1200, height: 600 });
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

/** Many short paragraphs, `name 0.` to `name n-1.`, so a reply is taller than the view. */
const lines = (name: string, n = 60) => Array.from({ length: n }, (_, i) => `${name} ${i}.`).join("\n\n") + "\n\n";

/** The Exchange's scroll position. */
const scrollTop = () => page.locator("#live").evaluate((live: any) => live.scrollTop as number);
/** Scroll the Exchange to `top` as the developer does: with input that scrolls (a wheel). */
const scrollTo = (top: number) => page.locator("#live").evaluate((live: any, top) => {
  live.dispatchEvent(new (globalThis as any).WheelEvent("wheel", { bubbles: true, deltaY: top - live.scrollTop }));
  live.scrollTop = top;
}, top);
const bottomGap = () => page.locator("#live").evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);

test("the Exchange follows streaming answers, pauses while reading and resumes at the bottom", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  const live = page.locator("#live");
  const head = page.locator("#tabbar");
  const composer = page.getByLabel("Message");

  // A first turn taller than the view.
  fake.script({ chunks: [lines("First")] });
  await composer.fill("go");
  await composer.press("Enter");
  await live.getByText("First 59.").waitFor();
  await page.locator(".working-line.last").waitFor();

  // Follow both partial output and completion.
  const headAt = await head.boundingBox();
  const composerAt = await composer.boundingBox();
  fake.script({ chunks: [lines("Second", 20), lines("More", 30)], holdLast: true });
  await composer.fill("again");
  await composer.press("Enter");
  await live.getByText("Second 19.").waitFor();
  // The new text may already be in the DOM one frame before ResizeObserver runs; a loaded machine can take seconds over those frames.
  const waitForBottom = () => page.waitForFunction(() => {
    const log = (globalThis as any).document.querySelector("#live");
    return log.scrollHeight - log.clientHeight - log.scrollTop <= 2;
  }, undefined, { timeout: 10_000 });
  await waitForBottom();
  const at = await scrollTop();
  expect(await bottomGap()).toBeLessThanOrEqual(2);
  fake.release();
  await live.getByText("More 29.").waitFor();
  await page.locator(".working-line.last").waitFor();
  await waitForBottom();
  expect(await scrollTop()).toBeGreaterThan(at);
  expect(await bottomGap()).toBeLessThanOrEqual(2);
  // The tab bar and the composer never moved: only the Exchange scrolls.
  expect(await head.boundingBox()).toEqual(headAt);
  expect((await composer.boundingBox())!.y).toBe(composerAt!.y);
  expect(await page.locator("#view").evaluate((view: any) => view.scrollHeight - view.clientHeight)).toBe(0);

  await scrollTo(0);
  const jump = page.getByRole("button", { name: /Jump to latest/ });
  await jump.waitFor();
  await jump.click();
  await jump.waitFor({ state: "hidden" });
  expect(await bottomGap()).toBeLessThanOrEqual(2);

  // Scrolled up to read: a turn started elsewhere does not move the view.
  await scrollTo(0);
  await jump.waitFor();
  fake.script({ chunks: [lines("Third")] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "once more" })).status).toBe(202);
  await live.getByText("Third 59.").waitFor();
  await page.locator(".working-line.last").waitFor();
  await jump.waitFor();
  expect(await scrollTop()).toBe(0);

  // Manually reaching the bottom resumes following even for externally started turns.
  await scrollTo(1e7);
  await jump.waitFor({ state: "hidden" });
  fake.script({ chunks: [lines("Fourth")] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "continue" })).status).toBe(202);
  await live.getByText("Fourth 59.").waitFor();
  await page.locator(".working-line.last").waitFor();
  await waitForBottom();
  expect(await bottomGap()).toBeLessThanOrEqual(2);

  // Switching away and back keeps where the Exchange was.
  await scrollTo(400);
  await jump.waitFor();
  await openSettingsPage(page, "Settings");
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await live.getByText("Fourth 59.").waitFor();
  expect(await scrollTop()).toBe(400);
}, 40_000);

for (const deep of [false, true]) test(`finishing a turn leaves inspected work open, focused and in place (${deep ? "inside output" : "summary"})`, async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  const live = page.locator("#live");
  const turn = live.locator(".turn");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_inspect", name: "shell", input: { command: "'inspect this output'" } } },
    { chunks: [lines("Reading"), "Finished."], holdLast: true },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: lines("Context", 20) })).status).toBe(202);
  await live.getByText("Reading 59.").waitFor();
  const card = turn.locator(".card[data-tool='shell'] > details");
  const summary = card.locator("> summary");
  // The developer scrolls to the work to inspect it.
  await live.dispatchEvent("wheel");
  await summary.scrollIntoViewIfNeeded();
  await summary.focus();
  await summary.press("Enter");
  await card.getByText("inspect this output", { exact: true }).first().waitFor();
  if (deep) {
    // Emulate tall output without depending on the shell's line limit.
    await card.evaluate(el => {
      el.style.minHeight = "1600px";
      el.dispatchEvent(new (globalThis as any).WheelEvent("wheel", { bubbles: true }));
      el.scrollIntoView({ block: "center" });
    });
    expect((await summary.boundingBox())!.y).toBeLessThan(0);
  }
  const y = (await summary.boundingBox())!.y;

  fake.release();
  await live.getByText("Finished.").waitFor();
  await turn.locator("details.worked > summary").waitFor();
  expect(await turn.locator("details.worked").getAttribute("open")).not.toBeNull();
  expect(await card.getAttribute("open")).not.toBeNull();
  expect(await summary.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
  expect(Math.abs((await summary.boundingBox())!.y - y)).toBeLessThan(2);
  await turn.locator("details.worked > summary").click();
  expect(await summary.isVisible()).toBe(false);
  await turn.locator("details.worked > summary").click();
  expect(await card.getByText("inspect this output", { exact: true }).first().isVisible()).toBe(true);
}, 30_000);

test("a turn started outside the page's composer shows as working there too", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  const live = page.locator("#live");

  fake.script({ chunks: [], toolUse: { id: "toolu_slow", name: "shell", input: { command: "Start-Sleep 3; 'slept'" } } }, { chunks: ["Done."] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "go" })).status).toBe(202);
  await page.locator(".working-line", { hasText: /Working \d+s · running shell for \d+s/ }).waitFor();
  expect(await page.getByRole("button", { name: "Interrupt" }).isEnabled()).toBe(true);
  await live.getByText("Done.").waitFor();
  await page.locator(".working-line.last", { hasText: /^Last turn \d+s/ }).waitFor();
});

/** Output under each command as it runs, for the tests of that preview. */
const showOutput = () => Bun.write(box.home + "/config.json", JSON.stringify({ desktop: { autoCollapseOutput: false } }));

for (const auto of [false, true]) test(`a command preview scrolls and ${auto ? "shows only in its open card by default" : "stays visible when output is kept open"}`, async () => {
  if (!auto) await showOutput();
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  const card = page.locator("#live .card[data-tool='shell']");

  fake.script({ chunks: [], toolUse: { id: "toolu_slow", name: "shell", input: { command: "([char]27 + '[31mfirst line' + [char]27 + '[0m'); ('wrapped ' * 60); 1..10; Start-Sleep 2; 'more output'; Start-Sleep 2; 'second line'" } } }, { chunks: ["Done."] });
  await page.getByLabel("Message").fill("go");
  await page.getByLabel("Message").press("Enter");

  const output = card.getByRole("region", { name: "Recent command output" });
  if (auto) {
    await card.locator(".status", { hasText: "running" }).waitFor();
    await page.waitForTimeout(1000);
    expect(await output.count()).toBe(0);
    await card.locator("summary").first().click();
  }
  await output.filter({ hasText: "10" }).waitFor();
  expect(await output.textContent()).toContain("first line");
  expect(await output.textContent()).not.toContain("[31m");
  expect(await output.evaluate(el => el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 2)).toBe(true);
  const height = await output.evaluate(el => el.clientHeight);
  expect(await output.evaluate(el => el.ownerDocument.defaultView!.getComputedStyle(el).scrollbarWidth)).toBe("none");
  await output.press("Control+Home");
  // Reading the output should not require keeping keyboard focus on the preview.
  await page.getByLabel("Message").focus();
  await output.filter({ hasText: "more output" }).waitFor();
  expect(await output.evaluate(el => el.scrollTop)).toBe(0);
  expect(await card.locator(".status").textContent()).toBe("running");
  expect(await card.locator("pre.output.live").textContent()).not.toContain("second line");

  await page.locator("#live").getByText("Done.").waitFor();
  if (auto) {
    // Opened while it ran, so its turn stays open; closed, it is one line again.
    await card.locator("summary").first().click();
    await card.locator("pre.output").first().waitFor({ state: "detached" });
  } else {
    await output.filter({ hasText: "second line" }).waitFor({ timeout: 3000 });
    expect(await output.evaluate(el => el.clientHeight)).toBe(height);
    expect(await output.evaluate(el => el.scrollTop)).toBe(0);
  }
  await page.keyboard.press("Control+o");
  expect(await card.locator("pre.output").first().textContent()).toContain("second line");
});

test("a running command that sends its output to a file says so, since it shows nothing until it ends", async () => {
  await showOutput();
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  const card = page.locator("#live .card[data-tool='shell']");

  fake.script({ chunks: [], toolUse: { id: "toolu_quiet", name: "shell", input: { command: "'hidden' *> quiet.log; Start-Sleep 3" } } }, { chunks: ["Done."] });
  await page.getByLabel("Message").fill("go");
  await page.getByLabel("Message").press("Enter");

  await card.locator(".live-note", { hasText: "Its output goes to a file" }).waitFor();
  expect(await card.locator("> details").getAttribute("open")).toBeNull();
  await page.locator("#live").getByText("Done.").waitFor();
  expect(await card.locator(".live-note").count()).toBe(0);
});

test("a permission answer pressed twice is sent once: the call is allowed and nothing is reported as wrong", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();

  fake.script({ chunks: [], toolUse: { id: "toolu_twice", name: "shell", input: { command: "Start-Sleep 2; 'ran'" } } }, { chunks: ["Done."] });
  await page.getByLabel("Message").fill("go");
  await page.getByLabel("Message").press("Enter");
  await page.getByRole("button", { name: "Always allow…" }).click();
  await page.getByRole("button", { name: "Save rule and allow" }).dblclick();

  await page.locator("#live").getByText("Done.").waitFor();
  expect(await page.getByText("has already been decided").count()).toBe(0);
});

test("while a command runs, its card says running and the turn's line says what it waits on; a prompt says it waits for the answer", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  const live = page.locator("#live");
  const card = live.locator(".card[data-tool='shell']");

  fake.script({ chunks: [], toolUse: { id: "toolu_slow", name: "shell", input: { command: "Start-Sleep 4; 'slept'" } } }, { chunks: ["Done."] });
  await page.getByLabel("Message").fill("go");
  await page.getByLabel("Message").press("Enter");

  // Asked first: the call has not run, and the turn waits for the developer.
  await page.getByRole("button", { name: "Allow", exact: true }).waitFor();
  expect(await card.locator(".status").textContent()).toBe("waiting for your answer");
  // No summary came with it, so the words are read from the command.
  expect(await card.locator(".does").textContent()).toBe("Wait 4 seconds");
  await page.locator(".working-line", { hasText: "waiting for your answer" }).waitFor();

  // Allowed: it is running, and the line names it with its own time.
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.locator(".working-line", { hasText: /Working \d+s · running shell for \d+s/ }).waitFor();
  expect(await card.locator(".status").textContent()).toBe("running");

  await live.getByText("Done.").waitFor();
  expect(await card.locator(".status").textContent()).toBe("exit 0");
  await page.locator(".working-line.last", { hasText: /^Last turn \d+s/ }).waitFor();
});

test("a command is one line in the model's words; its permission prompt and its open card show the command", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  const card = page.locator("#live .card[data-tool='shell']");
  const command = "Write-Output 'printed'; exit 3";
  fake.script({ chunks: [], toolUse: { id: "toolu_said", name: "shell", input: { command, summary: "Print a\nword." } } }, { chunks: ["Done."] });
  await page.getByLabel("Message").fill("go");
  await page.getByLabel("Message").press("Enter");

  await page.getByRole("button", { name: "Allow", exact: true }).waitFor();
  const prompt = await page.locator(".item.prompt").textContent();
  expect(prompt).toContain(command);
  expect(prompt).not.toContain("Print a word");
  expect(await card.locator("summary").first().textContent()).toBe("Print a wordwaiting for your answer");
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.locator("#live").getByText("Done.").waitFor();
  await page.locator(".worked > summary").click();
  expect(await card.locator("summary").first().textContent()).toBe("Print a wordexit 3");
  expect(await card.getAttribute("class")).toContain("failed");
  expect(await card.getByText("printed").count()).toBe(0);
  await card.locator("summary").first().click();
  expect(await card.locator("pre.command").textContent()).toBe(command);
  expect(await card.locator("pre.output").first().textContent()).toContain("printed");
});

test("closed output never flashes a full height preview for a brief burst of output", async () => {
  await Bun.write(box.home + "/config.json", JSON.stringify({ desktop: { autoCollapseOutput: true } }));
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.clock.install();
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator("#composer textarea").waitFor();
  // A shell sleep measures wall time, not time from first progress to exit. CI can
  // spend longer than the entire preview grace period just shutting down PowerShell.
  // Keep the UI clock under test control; let the real command finish at any speed.
  await page.clock.pauseAt(new Date(Date.now() + 2000));
  fake.script({ chunks: [], toolUse: { id: "brief", name: "shell", input: { command: "1..10; Start-Sleep -Milliseconds 900" } } }, { chunks: ["Done."] });
  await page.evaluate(`{
    const live = document.querySelector("#live");
    new MutationObserver(() => {
      if (live.querySelector("pre.output.live")) live.dataset.flashed = "yes";
    }).observe(live, { subtree: true, childList: true });
  }`);
  await post(`/api/sessions/${id}/messages`, { text: "quick command" });
  const done = page.locator("#live").getByText("Done.");
  for (let i = 0; i < 100 && !await done.isVisible(); i++) {
    await Bun.sleep(100);
    await page.clock.runFor(3);
  }
  expect(await done.isVisible()).toBe(true);
  await page.clock.runFor(500);
  await page.clock.resume();
  expect(await page.locator("#live").getAttribute("data-flashed")).toBeNull();
  await page.keyboard.press("Control+o");
  expect(await page.locator("#live pre.output").first().textContent()).toContain("10");
});

test("work shows as motion, not words: the running line shimmers, the message box breathes and a ring turns by the time; with reduced motion the words show", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  fake.script({ chunks: [], toolUse: { id: "toolu_moves", name: "shell", input: { command: "Start-Sleep 6", summary: "Wait a little" } } }, { chunks: ["Done."] });
  await page.getByLabel("Message").fill("go");
  await page.getByLabel("Message").press("Enter");
  // The words that say it is at work, each at most a pixel wide when motion says it instead.
  const words = () => page.evaluate(`[".card[data-running] .status", ".working-line .work-word", ".working-line .work-detail", ".tab .status.running"]
    .map(selector => (document.querySelector(selector)?.getBoundingClientRect().width ?? 0) > 1)`);
  const motion = () => page.evaluate(`[[".card .does", null], [".composer-box", "::before"]]
    .map(([selector, part]) => getComputedStyle(document.querySelector(selector), part).animationName)`);

  // Waiting for an answer is not work: nothing moves, and it says so.
  await page.getByRole("button", { name: "Allow", exact: true }).waitFor();
  expect(await motion()).toEqual(["none", "none"]);
  expect(await page.locator(".working-line .work-detail").evaluate((el) => el.getBoundingClientRect().width > 1)).toBe(true);
  expect(await page.locator(".working-line").textContent()).toMatch(/^Waiting for your answer \d+s/);

  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.locator(".card[data-running]").waitFor();
  await page.locator(".tab .status.running").waitFor({ state: "attached" });
  expect(await motion()).toEqual(["activity-sweep", "qm-breathe"]);
  expect(await words()).toEqual([false, false, false, false]);
  const ring = () => page.evaluate(`(el => [getComputedStyle(el).animationName, el.getBoundingClientRect().width > 8])(document.querySelector(".working-line .activity svg"))`);
  expect(await ring()).toEqual(["qm-turn", true]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await motion()).toEqual(["none", "none"]);
  expect(await words()).toEqual([true, true, true, true]);
  expect(await ring()).toEqual(["none", true]);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator("#live").getByText("Done.").waitFor();
  await page.locator(".working-line.last").waitFor();
  expect(await motion()).toEqual(["none", "none"]);
}, 30_000);
