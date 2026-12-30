import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/** Each fact of a running turn is told once, and never nowhere (#121). */
let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_SUGGESTIONS: "0" });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15_000);
  await page.goto(core.open);
});
afterAll(async () => {
  await browser?.close();
  await core?.stop();
  await fake?.stop();
  box?.cleanup();
});

const wait = (file: string) => ({ chunks: [], toolUse: { id: file, name: "shell", input: { command: `while (-not (Test-Path '${file}')) { Start-Sleep -Milliseconds 100 }`, timeout: 1 } } });

test("a wait on a third command is told in Activity, and by nothing in the chat", async () => {
  const made = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
  const { id } = (await made.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  fake.script(wait("one"), wait("two"), wait("three"), { chunks: [], toolUse: { id: "check", name: "job", input: { id: 3, wait: 30 } } }, { chunks: ["All done."] });
  await page.locator("#composer textarea").fill("go");
  await page.locator("#composer textarea").press("Enter");
  const awaited = page.locator(".activity-task", { hasText: "Wait for three to appear" });
  await awaited.filter({ hasText: "Waiting for command #3" }).waitFor();
  await page.evaluate(`document.documentElement.setAttribute("data-marks", "dots")`);
  expect(await awaited.locator(".activity-dot:visible").count()).toBe(1);
  expect(await awaited.locator(".task-mark:visible").count()).toBe(0);
  expect(await awaited.locator(".activity-label").getAttribute("title")).toContain("#3");
  expect(await awaited.locator("small .spoken").textContent()).toBe(" #3");
  await page.evaluate(`document.documentElement.removeAttribute("data-marks")`);
  expect(await page.locator(".activity-task").count()).toBe(2);
  expect(await page.locator('#live .card[data-tool="job"]').count()).toBe(0);
  for (const file of ["one", "two", "three"]) await Bun.write(`${box.work}/${file}`, "");
  await page.locator("#live").getByText("All done.", { exact: true }).waitFor();
}, 60_000);

/**
 * A long goal's screen, as a developer photographed it (2026-12-23): a plan, thoughts, the app's own reminder and
 * commands without a summary. What was wrong with it is what this holds: the same words twice, and code for words.
 */
test("a busy goal says each thing once, and in words", async () => {
  const made = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
  const { id } = (await made.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  const items = [{ content: "Raise the cap", status: "done" }, { content: "Finish the manual pass", status: "in_progress" }, { content: "Run the last check", status: "pending" }];
  const plan = (call: string) => ({ chunks: [], toolUse: { id: call, name: "tasks", input: { items } } });
  const loop = `cd .; $end=(Get-Date).AddSeconds(60); while((Get-Date) -lt $end -and -not (Test-Path 'pass-over') -and (Get-Process -Id $PID)){Start-Sleep -Milliseconds 100}`;
  fake.script(plan("p1"), { chunks: [], toolUse: { id: "begin", name: "shell", input: { command: "Get-Date" } } }, { chunks: ["The pass has started."] }, plan("p2"),
    { chunks: [], thinking: ["The review takes an hour, so I will look at its log now and then"], toolUse: { id: "look", name: "shell", input: { command: "Get-Date; Get-Process -Id $PID" } } },
    { chunks: [], toolUse: { id: "loop", name: "shell", input: { command: loop, timeout: 1 } } },
    { chunks: [], toolUse: { id: "poll", name: "job", input: { id: 1, wait: 30 } } }, { chunks: ["The pass is over."] });
  const message = page.locator("#composer textarea");
  await message.fill("Start the pass");
  await message.press("Enter");
  await page.locator(".working-line.last").waitFor();
  await message.fill("goal: get a successful review");
  await message.press("Enter");
  await page.locator(".activity-task", { hasText: "Waiting for command #1" }).waitFor();

  const shown = async (selector: string) => (await page.locator(selector).innerText()).split("\n").map((line) => line.trim()).filter(Boolean);
  const chat = await shown("#live");
  // The app's reminder to the model is one quiet line, its words folded away.
  expect(chat.filter((line) => /Reminder|open tasks/.test(line))).toEqual([]);
  expect(chat.filter((line) => line.startsWith("Note to the model"))).toEqual(["Note to the model from tasks"]);
  // Nothing in the running turn is said twice.
  const turn = await shown("#live .turn.running");
  expect(turn.filter((line, n) => turn.indexOf(line) !== n)).toEqual([]);
  // Commands are told by what they are for, in the chat and in Activity.
  expect(turn).toContain("See what is running");
  expect([...turn, ...(await shown(".activity-card"))].filter((line) => /\$|Get-|Start-Sleep|while\s*\(/.test(line))).toEqual([]);
  expect((await shown(".run-bar .run-count"))[0]).toMatch(/^[\d.]+[kM]? of 20M tokens$/);
  await Bun.write(`${box.work}/pass-over`, "");
  // Drain this session's final scripted response before the next test replaces the queue.
  await page.locator("#live").getByText("The pass is over.", { exact: true }).waitFor();
}, 60_000);

/** The strip on the message box shows two tasks; what it leaves out, and what needs the developer, it still says. */
test("the strip tells how many more run, and that one failed", async () => {
  const made = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
  const { id } = (await made.json()) as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  const until = (file: string, end = "") => ({ chunks: [], toolUse: { id: file, name: "shell", input: { command: `while (-not (Test-Path '${file}')) { Start-Sleep -Milliseconds 100 }${end}`, timeout: 1 } } });
  fake.script(until("s-fails", "; exit 3"), until("s-two"), until("s-three"), until("s-four"), { chunks: ["Four are running."] });
  const message = page.locator("#composer textarea");
  await message.fill("Start four");
  await message.press("Enter");
  // Four sequential PowerShell launches: check progress before waiting for the last pair.
  await page.getByRole("button", { name: /^Activity · [2-4] active/ }).waitFor();
  await page.getByRole("button", { name: /^Activity · 4 active/ }).waitFor();
  const link = page.locator(".activity-card .activity-link");
  await link.filter({ hasText: "+2 more" }).waitFor();
  expect(await page.locator(".activity-task").count()).toBe(2);
  await Bun.write(`${box.work}/s-fails`, "");
  await link.filter({ hasText: "1 failed · +1 more" }).waitFor();
  expect(await link.getAttribute("data-alert")).toBe("");
  // It sits on the message box and never moves it.
  const edges = await page.locator(".activity-card").evaluate((card) => [card.getBoundingClientRect().bottom, card.ownerDocument.querySelector(".composer-box")!.getBoundingClientRect().top]);
  expect(Math.abs(edges[0]! - edges[1]!)).toBeLessThanOrEqual(1);
  for (const file of ["s-two", "s-three", "s-four"]) await Bun.write(`${box.work}/${file}`, "");
}, 60_000);
