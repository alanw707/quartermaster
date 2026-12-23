import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The app's budget prompt (milestone twelve, ticket 03), driven in the installed Edge through Playwright
 * against the real `qm serve`: a session over its budget pauses before its next request, the sidebar says
 * it waits, and the question shows in the Exchange as a permission prompt does, with the amount to raise by;
 * Raise sends the paused request; Stop, on a later message, ends that turn with nothing sent.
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
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

test("a reached budget asks in the app: raise by an amount and the request goes on; stop ends the turn", async () => {
  // $0.0045 a turn at claude-sonnet-4-5's prices, against a budget of $0.004.
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ budgets: { session: { amount: 0.004, unit: "USD" } } }));
  const TURN = { input: 1000, output: 100 };
  fake.script({ chunks: ["First reply."], usage: TURN }, { chunks: ["Second reply."], usage: TURN });
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const started = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
  });
  expect(started.status).toBe(201);
  const id = ((await started.json()) as any).id as string;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();
  await page.locator("#composer textarea").waitFor();
  const send = async (text: string) => {
    const sent = await core!.api(`/api/sessions/${id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
    expect(sent.status).toBe(202);
  };

  await send("first");
  await page.locator("#live").getByText("First reply.").waitFor();
  await item.locator(".status", { hasText: "idle" }).waitFor();

  // The second message's request waits on the budget: asked in the Exchange, and the sidebar says so.
  await send("second");
  const prompt = page.locator(".item.prompt.budget-prompt");
  await prompt.waitFor();
  expect(await prompt.getAttribute("data-scope")).toBe("session");
  expect(await prompt.locator("pre").textContent()).toContain("Budget reached: the session's budget of $0.0040 is reached: $0.0045 spent.");
  await item.locator(".status", { hasText: "budget paused" }).waitFor();
  expect(fake.requests).toHaveLength(1);
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill("unsent budget draft");
  const review = page.getByRole("button", { name: "Review request", exact: true });
  expect(await page.getByRole("button", { name: /^(Send|Steer|Queue)$/ }).count()).toBe(0);
  for (const key of [undefined, "Enter", "Control+Enter"]) {
    if (key) await message.press(key);
    else await review.click({ timeout: 3000 });
    expect(await prompt.locator(".budget-raise").evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
    expect(await message.inputValue()).toBe("unsent budget draft");
    expect(await page.locator("#queue .chip").count()).toBe(0);
    expect(fake.requests).toHaveLength(1);
  }
  // The raise starts at the budget once more; set it, in page code, and raise.
  expect(await prompt.locator("input.budget-raise").inputValue()).toBe("0.004");
  await prompt.locator("input.budget-raise").fill("0.001");
  await prompt.getByRole("button", { name: "Raise and go on" }).click();
  await page.locator("#live").getByText("Second reply.").waitFor();
  await page.getByText("(budget raised by $0.0010 to $0.0050)").waitFor();
  expect(await prompt.getByRole("button").count()).toBe(0);
  expect(fake.requests).toHaveLength(2);
  await item.locator(".status", { hasText: "idle" }).waitFor();

  // $0.009 spent is past the raised $0.005: the third message is asked about before its request.
  await send("third");
  await page.locator(".item.prompt.budget-prompt .answer").waitFor();
  const waiting = (await page.evaluate(
    "Array.from(document.querySelectorAll('.item.prompt.budget-prompt')).filter((el) => el.querySelector('.answer')).length",
  )) as number;
  expect(waiting).toBe(1);
  await page.locator(".item.prompt.budget-prompt .answer").getByRole("button", { name: "Stop" }).click();
  await page.getByText("(stopped at the budget)").waitFor();
  await page.getByText("qm: the turn stopped at the budget: no request was sent.").waitFor();
  expect(fake.requests).toHaveLength(2);
}, 60_000);

test("a hard limit previews the new total, survives refresh and waits for an explicit raise at narrow width", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ budgets: { tree: { amount: 1, unit: "USD", hard: true } } }));
  fake.script({ chunks: ["Raised explicitly."], usage: { input: 1000, output: 100 } });
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const send = async (path: string, body: object) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const started = await send("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = await started.json() as { id: string };
  await page.locator('#sidebar [data-session="' + id + '"]').getByRole("link").click();
  await page.locator("#composer textarea").waitFor();
  await send("/api/sessions/" + id + "/messages", { text: "show the cost" });
  const prompt = page.locator(".budget-prompt .answer");
  await prompt.waitFor();
  await page.setViewportSize({ width: 410, height: 812 });
  await page.keyboard.press("F5");
  await prompt.waitFor();
  const summary = page.getByRole("group", { name: "Request budget" });
  expect(await summary.locator("dt").allTextContents()).toEqual(["Spent", "Reserved", "Next, up to"]);
  expect(await summary.locator("dd").allTextContents()).toEqual(["$0.00", "$0.00", "$1.71"]);
  await page.getByPlaceholder("Budget paused · Enter to review").press("Enter");
  expect(await page.locator(".budget-raise").evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
  expect(await page.locator(".budget-prompt").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const amount = prompt.getByRole("spinbutton");
  const raise = prompt.getByRole("button", { name: "Raise and go on" });
  expect((await send("/api/sessions/" + id + "/budget", { answer: "raise", by: 0.3 })).status).toBe(400);
  await amount.fill("0.3");
  expect(await raise.isDisabled()).toBe(true);
  expect(fake.requests).toHaveLength(0);
  await amount.fill("0.8");
  expect(await prompt.locator(".budget-total").textContent()).toBe("New limit $1.80");
  await raise.press("Enter");
  await page.locator("#live").getByText("Raised explicitly.").waitFor();
  expect(fake.requests).toHaveLength(1);
}, 60_000);
