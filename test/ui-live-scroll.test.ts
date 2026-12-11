import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * A running session's log follows its end only while the view is at the
 * bottom: a long reply streaming in is followed, and a developer who scrolled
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

/** How far the view is from its bottom, in pixels. */
const fromBottom = () => page.locator("#view").evaluate((view: any) => view.scrollHeight - view.scrollTop - view.clientHeight);
/** Scroll the view to `top` ("end" for its bottom). */
const scrollTo = (top: number | "end") => page.locator("#view").evaluate((view: any, top) => void (view.scrollTop = top === "end" ? view.scrollHeight : top), top);

async function untilAtBottom(): Promise<void> {
  for (let i = 0; i < 100 && (await fromBottom()) > 80; i++) await Bun.sleep(50);
}

test("a long reply streaming in is followed at the bottom; scrolled up to read, the view stays put as more arrives", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator("h2", { hasText: `Session ${id}` }).waitFor();
  const live = page.locator("#live");

  // At the bottom, the reply is followed as it streams, its last piece held back.
  fake.script({ chunks: [lines("First"), lines("More")], holdLast: true }, { chunks: [lines("Second")] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "go" })).status).toBe(202);
  await live.getByText("First 59.").waitFor();
  await untilAtBottom();
  expect(await fromBottom()).toBeLessThanOrEqual(80);
  fake.release();
  await live.getByText("More 59.").waitFor();
  await Bun.sleep(300);
  expect(await fromBottom()).toBeLessThanOrEqual(80);

  // Scrolled up to read: the next turn's message and reply do not pull the view down.
  await scrollTo(0);
  await Bun.sleep(200);
  expect((await post(`/api/sessions/${id}/messages`, { text: "again" })).status).toBe(202);
  await live.getByText("Second 59.").waitFor();
  await Bun.sleep(300);
  expect(await page.locator("#view").evaluate((view: any) => view.scrollTop)).toBe(0);

  // Back at the bottom, it follows again.
  await scrollTo("end");
  await Bun.sleep(200);
  fake.script({ chunks: [lines("Third")] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "once more" })).status).toBe(202);
  await live.getByText("Third 59.").waitFor();
  await Bun.sleep(300);
  expect(await fromBottom()).toBeLessThanOrEqual(80);
}, 30_000);

test("a turn started outside the page's composer shows as working there too", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator("h2", { hasText: `Session ${id}` }).waitFor();
  const live = page.locator("#live");

  fake.script({ chunks: [], toolUse: { id: "toolu_slow", name: "shell", input: { command: "Start-Sleep 3; 'slept'" } } }, { chunks: ["Done."] });
  expect((await post(`/api/sessions/${id}/messages`, { text: "go" })).status).toBe(202);
  await live.locator(".ticker", { hasText: /Working \d+s · running shell for \d+s/ }).waitFor();
  expect(await page.getByRole("button", { name: "Interrupt" }).isEnabled()).toBe(true);
  await live.getByText("Done.").waitFor();
  expect(await live.locator(".ticker").count()).toBe(0);
});

test("a running command's card shows what it has printed so far, and its result replaces that", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator("h2", { hasText: `Session ${id}` }).waitFor();
  const card = page.locator("#live .card[data-tool='shell']");

  fake.script({ chunks: [], toolUse: { id: "toolu_slow", name: "shell", input: { command: "'first line'; Start-Sleep 4; 'second line'" } } }, { chunks: ["Done."] });
  await page.getByLabel("Message").fill("go");
  await page.getByLabel("Message").press("Enter");

  await card.locator("pre.output.live", { hasText: "first line" }).waitFor();
  expect(await card.locator(".status").textContent()).toBe("running");
  expect(await card.locator("pre.output.live").textContent()).not.toContain("second line");

  await page.locator("#live").getByText("Done.").waitFor();
  expect(await card.locator("pre.output.live").count()).toBe(0);
  expect(await card.locator("pre.output").first().textContent()).toContain("second line");
});

test("a running command that sends its output to a file says so, since it shows nothing until it ends", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  const { id } = (await response.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator("h2", { hasText: `Session ${id}` }).waitFor();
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
  await page.locator("h2", { hasText: `Session ${id}` }).waitFor();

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
  await page.locator("h2", { hasText: `Session ${id}` }).waitFor();
  const live = page.locator("#live");
  const card = live.locator(".card[data-tool='shell']");

  fake.script({ chunks: [], toolUse: { id: "toolu_slow", name: "shell", input: { command: "Start-Sleep 4; 'slept'" } } }, { chunks: ["Done."] });
  await page.getByLabel("Message").fill("go");
  await page.getByLabel("Message").press("Enter");

  // Asked first: the call has not run, and the turn waits for the developer.
  await page.getByRole("button", { name: "Allow", exact: true }).waitFor();
  expect(await card.locator(".status").textContent()).toBe("not run yet");
  await live.locator(".ticker", { hasText: "waiting for your answer" }).waitFor();

  // Allowed: it is running, and the line names it with its own time.
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await live.locator(".ticker", { hasText: /Working \d+s · running shell for \d+s/ }).waitFor();
  expect(await card.locator(".status").textContent()).toBe("running");

  await live.getByText("Done.").waitFor();
  expect(await card.locator(".status").textContent()).toBe("exit 0");
  expect(await live.locator(".ticker").count()).toBe(0);
});
