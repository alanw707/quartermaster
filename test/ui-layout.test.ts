import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { failure, startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { fillPercent, shownSegments } from "../ui/state/bars.ts";
import { shownTab } from "../ui/state/drawer.ts";

/** Three-pane desktop journeys in Edge against the real core and a fake provider. */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;
/** Every API path the page asked for, in order. */
let asked: string[];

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
  asked = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) asked.push(`${request.method()} ${url.pathname}`);
  });
});

afterEach(async () => {
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

async function session(input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(SONNET, input, { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Start a session through the API, as another window of the app would. */
async function startByApi(permissionLevel = "ask", model = "claude-sonnet-4-5"): Promise<string> {
  const response = await post("/api/sessions", { provider: "anthropic", model, cwd: box.work, permissionLevel });
  expect(response.status).toBe(201);
  return ((await response.json()) as any).id;
}

/** A session's entry in the sidebar. */
const item = (id: string) => page.locator(`#sidebar [data-session="${id}"]`);
/** A session's tab. */
const tab = (id: string) => page.locator(`#tabs [data-session="${id}"]`).locator("button[aria-pressed]");

test("the sidebar groups sessions by folder and shows each one's status changing live, without polling", async () => {
  fake.script({ chunks: ["Hello."], usage: { input: 10, output: 2 } });
  const past = await session("hi\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  // The past session, under its folder.
  await item(past).locator(".status", { hasText: "ended" }).waitFor();
  const group = page.locator("#sidebar details.folder", { has: page.locator(`[data-session="${past}"]`) });
  expect(await group.locator("summary").getAttribute("title")).toBe(box.work);
  expect(await group.locator("summary").textContent()).toBe(basename(box.work));

  // A session started elsewhere appears; its status follows its turn and its permission prompt.
  const id = await startByApi();
  await item(id).locator(".status", { hasText: "idle" }).waitFor();
  expect(await group.locator("[data-session]").count()).toBe(2);
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "a.txt", content: "a\n" } } },
    { chunks: ["Written."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "write it" })).status).toBe(202);
  await item(id).locator(".status", { hasText: "waiting for permission" }).waitFor();
  expect(await item(id).getAttribute("class")).toContain("waiting");
  expect((await post(`/api/sessions/${id}/permissions/toolu_w1`, { answer: "allow" })).status).toBe(200);
  await item(id).locator(".status", { hasText: "idle" }).waitFor();
  expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);
  await item(id).locator(".status", { hasText: "ended" }).waitFor();

  // The list was read once, by the sessions view; the sidebar's changes came on one stream.
  expect(asked.filter((a) => a === "GET /api/sessions")).toHaveLength(1);
  expect(asked.filter((a) => a === "GET /api/sessions/events")).toHaveLength(1);

  // An ended session opens its past view from the sidebar.
  await item(id).getByRole("link").click();
  await page.locator(`h2[data-conversation="${id}"]`).waitFor();
  expect(await page.locator("#exchange").textContent()).toContain("Written.");
}, 30_000);

test("two tabs stream at once; a tab switched back to shows what arrived meanwhile, on the stream it never closed", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const a = await startByApi("allow-edits");
  const b = await startByApi("allow-edits");
  fake.script({ chunks: ["Alpha is ", "done."], holdLast: true, usage: { input: 100, output: 10 } }, { chunks: ["Beta replied."], usage: { input: 100, output: 10 } });

  // Both open as tabs from the sidebar.
  await item(a).locator(".status", { hasText: "idle" }).waitFor();
  await item(a).getByRole("link").click();
  await tab(a).waitFor();
  await page.getByLabel("Message").fill("go alpha");
  await page.getByRole("button", { name: "Send" }).click();
  await page.locator("#live").getByText("Alpha is").waitFor();

  await item(b).getByRole("link").click();
  await tab(b).waitFor();
  expect(await page.locator("h2").getAttribute("data-conversation")).toBe(b);
  expect(await page.locator("h2").innerText()).not.toContain(b);
  await page.getByLabel("Message").fill("go beta");
  await page.getByRole("button", { name: "Send" }).click();
  await page.locator("#live").getByText("Beta replied.").waitFor();
  // Alpha's reply is still streaming, its last piece held.
  expect(await item(a).locator(".status").textContent()).toBe("running");

  // Alpha finishes while its tab is hidden.
  fake.release();
  await item(a).locator(".status", { hasText: "idle" }).waitFor();
  await tab(a).click();
  const live = page.locator("#live");
  await live.getByText("Alpha is done.").waitFor();
  // A line only the stream carries (the record's usage item reads differently): the stream heard it while hidden.
  // Attached: a finished turn folds its usage line under "Worked for" (ADR-0017).
  await live.getByText("turn 1 cost: $0.000450 (anthropic, USD)").waitFor({ state: "attached" });
  expect(await live.textContent()).toContain("go alpha");

  expect(await tab(a).ariaSnapshot()).toContain("go alpha idle");
  // Its model is the message box's to show, not its name's.
  expect(await tab(a).textContent()).not.toContain("claude");
  expect(await tab(a).ariaSnapshot()).not.toContain(a);

  // Each tab's stream was opened once; switching opened nothing.
  expect(asked.filter((x) => x === `GET /api/sessions/${a}/events`)).toHaveLength(1);
  expect(asked.filter((x) => x === `GET /api/sessions/${b}/events`)).toHaveLength(1);
  expect(await page.locator("#tabs [aria-pressed]").count()).toBe(2);

  // Closing the shown tab shows the one beside it; the closed session keeps running in the core.
  await page.locator(`#tabs [data-session="${a}"] .close`).click();
  await page.locator(`h2[data-conversation="${b}"]`).waitFor();
  expect(await page.locator("#tabs [aria-pressed]").count()).toBe(1);
  expect(await item(a).locator(".status").textContent()).toBe("idle");
}, 30_000);

test("an ended session offers Continue; continued, it takes messages in its tab, in the same record", async () => {
  fake.script({ chunks: ["First reply."], usage: { input: 100, output: 10 } });
  const id = await session("first\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  await item(id).getByRole("link").click();
  await page.locator("#exchange").getByText("First reply.").waitFor();
  await page.getByRole("button", { name: "Continue" }).click();

  // Its tab opens, live: the exchange so far, the break marked, and the composer.
  await tab(id).waitFor();
  const live = page.locator("#live");
  await live.getByText("First reply.").waitFor();
  expect(await live.textContent()).toContain("continued");
  await item(id).locator(".status", { hasText: "idle" }).waitFor();

  fake.script({ chunks: ["Second reply."], usage: { input: 200, output: 10 } });
  await page.getByLabel("Message").fill("second");
  await page.getByRole("button", { name: "Send" }).click();
  await live.getByText("Second reply.").waitFor();
  expect(box.recordFiles()).toHaveLength(1);
  expect(readFileSync(box.recordFiles()[0]!, "utf8")).toContain('"session_resumed"');

  // Ended again in its tab, it offers Continue there, and continues in the same tab.
  await page.getByRole("button", { name: "Session menu" }).click();
  await page.getByRole("button", { name: "End session" }).click();
  await page.getByRole("group", { name: "End session?" }).getByRole("button", { name: "Yes" }).click();
  // The live line, not the first ending's, which the history shows above it.
  // Attached: the live session-end line folds into the finished turn (ADR-0017).
  await live.locator(".item.meta pre", { hasText: "Session ended by you" }).waitFor();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Message").waitFor();
  expect(await page.locator("#tabs [aria-pressed]").count()).toBe(1);
}, 30_000);

const HANDOFF = ["## Goal\nRename the widget.", "## Next steps\nRename it."].join("\n\n");

test("a session that ended in a Handoff offers its Handoff, not Continue", async () => {
  fake.script(
    { chunks: ["Found it."], usage: { input: 1000, output: 100 } },
    { chunks: [HANDOFF], usage: { input: 1200, output: 300 } },
  );
  const id = await session("find the widget\n/handoff\nq\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  await item(id).locator(".status", { hasText: "Handoff drafted, not started" }).waitFor();
  await item(id).getByRole("link").click();
  await page.getByLabel("Handoff text").waitFor();
  expect(await page.getByText("This session ended in a Handoff").count()).toBe(1);
  expect(await page.getByRole("button", { name: "Continue" }).count()).toBe(0);
  expect(await page.getByRole("button", { name: "Start new session" }).count()).toBe(1);

  // The core refuses to continue it too, naming its Handoff.
  const refused = await post(`/api/sessions/${id}/continue`);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ reason: "handoff", handoff: { sessionId: id, startedSessionId: null } });
}, 30_000);

test("Activity is a wide transient strip above Chat and hands completed work to Workers history", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "checks", name: "shell", input: {
      command: "# bun test\nwhile (-not (Test-Path 'finish.txt')) { Start-Sleep -Milliseconds 100 }; '2 pass'; '0 fail'",
      timeout: 1,
    } } },
    { chunks: ["Checks are running."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const id = await startByApi("yolo");
  await item(id).getByRole("link").click();
  const card = page.locator(".activity-card");
  const running = page.getByRole("button", { name: /^Activity · 1 active/ });
  const tools = page.getByRole("button", { name: "Tools panel" });
  const analysis = page.getByRole("combobox", { name: "Analysis view" });
  const team = page.getByRole("region", { name: "Team activity" });
  const bounds = async (selector: string) => (await page.locator(selector).boundingBox())!;
  const checkCard = async () => {
    // Sample all positions in the same layout pass after a viewport resize.
    const [position, body, header, exchange, footer, content, composer] = await card.evaluate(async node => {
      const doc = node.ownerDocument;
      await new Promise<void>(resolve => doc.defaultView!.requestAnimationFrame(() => resolve()));
      const rect = (selector: string) => doc.querySelector(selector)!.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number };
      return [rect(".activity-card"), rect(".live-body"), rect("#tabbar"), rect(".exchange-pane"), rect(".live-foot"), rect(".exchange-content"), rect("#composer .composer-box")] as const;
    });
    expect(await card.count()).toBe(1);
    expect(position.width).toBeLessThan(body.width);
    expect(position.x).toBeGreaterThanOrEqual(body.x);
    expect(position.x + position.width).toBeLessThanOrEqual(body.x + body.width);
    expect(position.y).toBeGreaterThanOrEqual(header.y + header.height);
    expect(exchange.height).toBeGreaterThan(0);
    expect(exchange.y + exchange.height).toBeLessThanOrEqual(footer.y + 1);
    // In the footer, on the message box's top edge: never over the conversation, and joined to the box.
    expect(position.y).toBeGreaterThanOrEqual(exchange.y + exchange.height - 1);
    expect(Math.abs(position.y + position.height - composer.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(position.width - content.width)).toBeLessThanOrEqual(32);
  };

  await page.getByRole("textbox", { name: "Message" }).waitFor();
  expect(await card.count()).toBe(0);
  expect((await post(`/api/sessions/${id}/messages`, { text: "Run checks" })).status).toBe(202);
  await running.waitFor();
  await page.locator("#live").getByText("Checks are running.").waitFor();
  expect(await running.innerText()).toContain("Wait for finish.txt to appear");
  for (const width of [360, 640, 1100, 1600, 2800]) {
    await page.setViewportSize({ width, height: 900 });
    await checkCard();
  }

  // Even with a wide center pane, an open non-Workers drawer gets the compact layout.
  await tools.click();
  await analysis.waitFor();
  await checkCard();
  const chat = await bounds(".live-layout");
  const drawer = await bounds("#drawer");
  expect(chat.x + chat.width).toBeLessThanOrEqual(drawer.x + 1);
  await running.press("Enter");
  await team.getByText("Background command #1").waitFor();
  expect(await analysis.evaluate(node => node === node.ownerDocument.activeElement)).toBe(true);
  expect(await card.count()).toBe(0);
  await analysis.press("Escape");
  await running.waitFor();
  await checkCard();

  // In the narrow overlay, Chat is inert and Workers is available from the drawer selector.
  await page.setViewportSize({ width: 410, height: 780 });
  await running.press("Enter");
  await team.waitFor();
  expect(await analysis.evaluate(node => node === node.ownerDocument.activeElement)).toBe(true);
  expect(await card.count()).toBe(0);
  await analysis.selectOption("usage");
  expect(await card.isVisible()).toBe(false);
  await analysis.selectOption("workers");
  await team.waitFor();
  await analysis.press("Escape");
  await running.waitFor();
  await checkCard();

  await Bun.write(join(box.work, "finish.txt"), "done");
  await card.waitFor({ state: "detached" });
  await tools.click();
  await analysis.selectOption("workers");
  const history = team.locator("summary", { hasText: "Activity history" });
  await history.press("Enter");
  await team.getByText("Completed", { exact: true }).waitFor();
  expect(await card.count()).toBe(0);
  await history.press("Escape");
  await tools.click();
  await history.waitFor();
  await analysis.press("Escape");
  expect(await card.count()).toBe(0);
  expect(fake.requests).toHaveLength(2);
}, 30_000);

test("Usage reports one net estimate and shows retrieval overhead in the breakdown", async () => {
  fake.script({ chunks: ["Done"], usage: { input: 100, output: 20 } });
  const id = await session("hello\n");
  core = await serve(box);
  await page.route(`**/sessions/${id}/savings`, route => route.fulfill({ json: {
    requests: 1, preview: 120, reference: 0, summary: 0, missing: 0, retrieval: { overhead: 20, net: 100 },
    usage: { requests: 1, input: 100, cached: 0, written: 0, output: 20, saved: 120, cacheReported: true },
  } }));
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  await page.getByRole("button", { name: "Tools panel" }).click();
  await page.locator("#analysis-view").selectOption("usage");
  const report = page.locator("#drawer .context-savings");
  const summary = report.locator("summary");
  expect(await summary.innerText()).toContain("50.0% less input · ≈ 100 tokens saved");
  await summary.click();
  expect(await report.innerText()).toContain("Gross savings");
  expect(await report.innerText()).toContain("Retrieval overhead");
  expect(await report.innerText()).toContain("-20");
  expect(await report.innerText()).not.toContain("History summaries");
  const method = report.getByRole("button", { name: "How savings are estimated" });
  expect(await method.getAttribute("aria-expanded")).toBe("false");
  await method.click();
  expect(await report.innerText()).toContain("220 estimated without known savings → 120 used");
}, 30000);

test("missing originals never turn known retrieval costs into a positive headline", async () => {
  fake.script({ chunks: ["Done"], usage: { input: 100, output: 20 } });
  const id = await session("hello\n");
  core = await serve(box);
  await page.route(`**/sessions/${id}/savings`, route => route.fulfill({ json: {
    requests: 1, preview: 15, reference: 0, summary: 0, missing: 1, retrieval: { overhead: 30, net: -15 },
    usage: { requests: 1, input: 100, cached: 0, written: 0, output: 20, saved: 15, cacheReported: true },
  } }));
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  await page.getByRole("button", { name: "Tools panel" }).click();
  await page.locator("#analysis-view").selectOption("usage");
  const report = page.locator("#drawer .context-savings");
  const summary = report.locator("summary");
  expect(await summary.innerText()).toContain("Incomplete");
  expect(await summary.innerText()).not.toContain("%");
  await summary.click();
  expect(await report.innerText()).toContain("Known gross savings");
  expect(await report.innerText()).toContain("-30");
}, 30000);

test("partial context savings compare known input reductions with usage including output and cache", async () => {
  fake.script({ chunks: ["Done"], usage: { input: 100, output: 20 } });
  const id = await session("hello\n");
  core = await serve(box);
  await page.route(`**/sessions/${id}/savings`, route => route.fulfill({ json: {
    requests: 3, preview: 100, reference: 100, summary: 0, missing: 1,
    usage: { requests: 2, input: 30, cached: 50, written: 20, output: 50, saved: 100, cacheReported: true },
  } }));
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  await page.getByRole("button", { name: "Tools panel" }).click();
  await page.locator("#analysis-view").selectOption("usage");
  const savings = page.locator("#drawer .context-savings");
  await savings.locator("summary").click();
  expect(await savings.locator("summary").textContent()).toContain("40.0% on 2 of 3 requests · partial");
  expect(await savings.textContent()).toContain("50.0% input · 40.0% including output");
  expect(await savings.textContent()).toContain("250 estimated without known savings → 150 used");
}, 30000);

test("the drawer's tabs show the current session's cost, context, requests and Handoff", async () => {
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
  fake.script(
    { chunks: ["Reading."], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } }, usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1100, output: 10, cacheRead: 900 } },
  );
  const id = await session("read the notes\n");
  core = await serve(box);
  await page.goto(core.open);

  // With no session shown, the drawer shows Proposals, the one tab that needs no session; the others wait for one.
  await page.getByRole("button", { name: "Tools panel" }).click();
  const drawer = page.locator("#drawer");
  await drawer.locator("#analysis-view:has(option[value=proposals]:checked)").waitFor();
  expect(await drawer.locator("#analysis-view option[value=usage]").isDisabled()).toBe(true);
  await drawer.locator("#proposals").waitFor();

  await item(id).getByRole("link").click();
  // The past session's page reads as the conversation first: the Exchange comes before Cost and Requests.
  await page.locator("#exchange").getByText("Read it.").waitFor();
  const order = await page.locator(".past-session").evaluate((view) => [...view.querySelectorAll("#exchange, .archive-total, .archive-requests")].map((e) => e.id || e.className));
  expect(order).toEqual(["exchange", "archive-total", "archive-requests"]);
  expect(await page.locator(".past-session #cost").count()).toBe(0);
  expect(await page.locator(".archive-requests").getAttribute("open")).toBeNull();
  expect(await page.locator(".past-session #requests").count()).toBe(0);
  await page.locator(".archive-requests > summary").click();
  // The archive and the drawer can be side by side. The center pane, rather
  // than the window width, determines whether all counters fit on one line.
  const viewport = page.viewportSize()!;
  await page.locator(".past-session .tool-report > summary").click();
  await page.locator(".past-session #tool-results .tool a").first().click();
  await page.locator(".past-session #tool-results tr.call").first().waitFor();
  for (const width of [1133, 360, 410, 768, 960, 1400, 1920]) {
    await page.setViewportSize({ width, height: 1650 });
    const view = page.locator(".past-session");
    if (width === 1133 && process.env.QM_ARCHIVE_SHOT) await view.screenshot({ path: process.env.QM_ARCHIVE_SHOT });
    const overflow = await view.evaluate((root: any) => {
      const cells = [...root.querySelectorAll("#cost tbody td, #requests tbody td, #tool-results tbody td:not(:empty)")];
      const outside = [root, root.parentElement, ...cells].filter(el => el.scrollWidth > el.clientWidth + 1 || el.clientWidth === 0);
      return outside.map(el => [el.tagName, el.className, el.clientWidth, el.scrollWidth]);
    });
    expect(overflow).toEqual([]);
    expect(await view.locator(".archive-total").isVisible()).toBe(true);
    expect(await view.locator("#requests .did a").count()).toBe(2);
  }
  await page.setViewportSize(viewport);
  await drawer.locator(".context-savings summary").waitFor();
  expect(await drawer.locator(".context-savings summary").textContent()).toBe("Context savings · none yet");
  await drawer.locator(".context-savings summary").click();
  expect(await drawer.locator(".context-savings").textContent()).toContain("3,030 tokens used");
  await drawer.locator(".context-savings summary").click();
  // Usage: one row per turn, and the total; the context by kind.
  await drawer.locator(".usage-turns > summary").click();
  await drawer.locator("#context-turns tbody tr", { hasText: "total" }).waitFor();
  expect(await drawer.locator("#context-turns tbody tr").count()).toBe(2);
  const original = page.viewportSize()!;
  await page.setViewportSize({ width: 410, height: 780 });
  const coverage = drawer.locator(".price-coverage").first();
  expect(await coverage.locator("summary").textContent()).toBe("2 priced replies");
  await coverage.locator("summary").focus();
  await page.keyboard.press("Enter");
  await coverage.getByText("2 requests", { exact: false }).waitFor();
  expect(await coverage.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  if (process.env.QM_COVERAGE_SHOT) await drawer.screenshot({ path: process.env.QM_COVERAGE_SHOT });
  const row = drawer.locator("#context-turns tbody tr").first();
  await drawer.getByText("Tokens by turn · estimated breakdown").waitFor();
  expect(await row.locator(".turn-message").innerText()).toContain("read the notes");
  expect(await row.evaluate((el: any) => Array.from(el.cells).every((cell: any) =>
    cell.clientWidth > 0 && cell.scrollWidth <= cell.clientWidth + 1
  ))).toBe(true);
  await page.setViewportSize(original);
  expect(await drawer.locator(".legend").textContent()).toContain("Tool results");
  expect(await drawer.getByText("Back to the session").count()).toBe(0);

  await drawer.locator("#analysis-view").selectOption("inspector");
  await drawer.locator("#requests tbody tr").nth(1).waitFor();
  // The page leaves its own Requests to the drawer while the drawer shows them.
  await page.locator("#requests-in-drawer").waitFor();
  expect(await page.locator("#requests").count()).toBe(1);
  // A click anywhere on a request's row opens it.
  await drawer.locator("#requests tbody tr").nth(1).locator("td").last().click();
  await drawer.locator("#parts tbody tr").first().waitFor();
  expect(await drawer.locator("#parts").textContent()).toContain("Tool result");
  expect(await drawer.locator("#parts").evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await drawer.getByRole("link", { name: "All requests" }).click();
  await drawer.locator("#requests").waitFor();

  await drawer.locator("#analysis-view").selectOption("handoff");
  // An ended session cannot hand off as it stands: the panel says how to.
  await drawer.getByText("No Handoff in this session. A Handoff is drafted from a running session").waitFor();

  // Toggled away, and the middle pane is untouched.
  await page.getByRole("button", { name: "Tools panel" }).click();
  expect(await page.locator("#drawer").count()).toBe(0);
  expect(await page.locator("#exchange").textContent()).toContain("Read it.");
}, 30_000);

test("the new-session form preselects the settings' provider and model, lists recent folders, and takes a folder from the system dialog", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ provider: "anthropic", model: "claude-haiku-4-5" }));
  const other = join(box.work, "other");
  mkdirSync(join(other, ".quartermaster"), { recursive: true });
  writeFileSync(join(other, ".quartermaster", "config.json"), JSON.stringify({ model: "claude-3-haiku-20240307" }));
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await startByApi();
  // The desktop app's dialog, as the Tauri shell exposes it to the page: it answers with the other folder.
  await page.addInitScript((folder: string) => {
    (globalThis as any).__dialogCalls = [];
    (globalThis as any).__TAURI_INTERNALS__ = {
      invoke: async (command: string, args: unknown) => {
        (globalThis as any).__dialogCalls.push({ command, args });
        return folder;
      },
    };
  }, other);
  await page.goto(core.open);
  await page.locator(".cc-top").getByRole("button", { name: "Sessions" }).click();

  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder", { exact: true }).waitFor();
  expect(await page.getByLabel("Provider").inputValue()).toBe("anthropic");
  expect(await page.getByLabel("Model").inputValue()).toBe("claude-haiku-4-5");

  // The folder sessions last started in, a click away.
  const recent = page.getByRole("group", { name: "Recent folders" });
  await recent.getByRole("button", { name: box.work, exact: true }).click();
  expect(await page.getByLabel("Project folder", { exact: true }).inputValue()).toBe(box.work);

  // The system dialog: its folder fills the field, and that project's model is preselected.
  await page.getByRole("button", { name: "Choose folder…" }).click();
  await page.getByLabel("Model").and(page.locator(":has(option[value='claude-3-haiku-20240307']:checked)")).waitFor();
  expect(await page.getByLabel("Project folder", { exact: true }).inputValue()).toBe(other);
  const calls = await page.evaluate(() => (globalThis as any).__dialogCalls);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ command: "plugin:dialog|open", args: { options: { directory: true, multiple: false } } });

  // A model picked by hand stays put when another folder is picked.
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  await recent.getByRole("button", { name: box.work, exact: true }).click();
  expect(await page.getByLabel("Model").inputValue()).toBe("claude-sonnet-4-5");

  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Message").waitFor();
  expect(await page.locator("#session-menu .facts").textContent()).toContain(`anthropic, claude-sonnet-4-5 in ${box.work}`);
}, 30_000);

test("in a plain browser the folder is typed: no dialog button is offered", async () => {
  core = await serve(box);
  await page.goto(core.open);
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder", { exact: true }).waitFor();
  expect(await page.getByRole("button", { name: "Choose folder…" }).count()).toBe(0);
  // No session has run yet, so there are no recent folders either.
  expect(await page.getByRole("group", { name: "Recent folders" }).count()).toBe(0);
}, 30_000);

test("the new-session form offers the model's thinking levels and context windows, and the session starts with the ones picked", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-6", thinking: "xhigh" }));
  fake.script({ chunks: ["Hello."] });
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  // One model is listed with a second context window, so the row of windows has something to choose.
  await page.route("**/api/providers/anthropic/models", async (route) => {
    const listed = await (await route.fetch()).json();
    const opus = listed.models.find((m: any) => m.id === "claude-opus-4-7");
    opus.contextWindows = [{ tokens: 200_000, source: "test" }, ...opus.contextWindows];
    await route.fulfill({ json: listed });
  });
  const starts: any[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/sessions") starts.push(request.postDataJSON());
  });
  await page.goto(core.open);
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder", { exact: true }).waitFor();

  // The settings ask for xhigh; this model stops at high, so high is picked and the form says why.
  const thinking = page.getByRole("radiogroup", { name: "Thinking" });
  expect(await thinking.getByRole("radio").evaluateAll((radios) => radios.map((radio) => (radio as any).value))).toEqual(["off", "minimal", "low", "medium", "high"]);
  expect(await thinking.getByRole("radio", { name: "High", exact: true }).isChecked()).toBe(true);
  expect(await thinking.locator(".hint").textContent()).toContain("Extra high is not one of this model's levels");
  // One window: the model's own line says it, and nothing is asked.
  expect(await page.getByLabel("Model").locator("option:checked").textContent()).toContain("1,000,000 tokens");
  expect(await page.getByRole("radiogroup", { name: "Context window" }).count()).toBe(0);

  // A model that does not think has no levels to pick.
  await page.getByLabel("Model").selectOption("claude-3-5-haiku-20241022");
  await page.getByText("This model answers without thinking first.").waitFor();
  expect(await thinking.count()).toBe(0);

  // A model that takes xhigh gets the level the settings asked for all along; its two windows are a choice.
  await page.getByLabel("Model").selectOption("claude-opus-4-7");
  expect(await thinking.getByRole("radio", { name: "Extra high" }).isChecked()).toBe(true);
  const windows = page.getByRole("radiogroup", { name: "Context window" });
  expect(await windows.getByRole("radio", { name: "1M" }).isChecked()).toBe(true);
  // The arrow keys move along a row, as along any radio group.
  await thinking.getByRole("radio", { name: "Extra high" }).focus();
  await page.keyboard.press("ArrowLeft");
  expect(await thinking.getByRole("radio", { name: "High", exact: true }).isChecked()).toBe(true);
  await windows.getByRole("radio", { name: "200k" }).check();
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  // The core has the last word: the window the test invented is not one this model offers.
  await page.getByText("claude-opus-4-7 has no context window of 200000 tokens").waitFor();
  expect(starts.at(-1)).toMatchObject({ model: "claude-opus-4-7", thinking: "high", contextWindow: 200_000 });

  // Back on its real window, the session starts, thinking as picked: its record and the composer both say so.
  await windows.getByRole("radio", { name: "1M" }).check();
  await thinking.getByRole("radio", { name: "Low" }).check();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Message").waitFor();
  expect(starts.at(-1)).toMatchObject({ thinking: "low", contextWindow: 1_000_000 });
  const start = box.records()[0]!.find((event) => event.type === "session_start") as any;
  expect(start.settings.thinking).toBe("low");
  expect(start.contextLimit.tokens).toBe(1_000_000);
  expect(await page.getByRole("combobox", { name: "Thinking level" }).inputValue()).toBe("low");
}, 60_000);

test("the composer's model menu is worked by the keyboard alone: open, move, pick, close", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const id = await startByApi();
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  await page.getByLabel("Message").waitFor();

  const button = page.locator(".model-button");
  const menu = page.getByRole("menu", { name: "Model" });
  const focused = () => page.evaluate("document.activeElement?.querySelector('.label')?.textContent ?? document.activeElement?.className");
  const names = async () => menu.getByRole("group", { name: "Anthropic" }).locator(".label").allTextContents();
  const ids = async () => menu.getByRole("group", { name: "Anthropic" }).getByRole("menuitemradio").evaluateAll((items) => items.map((item) => (item as any).dataset.model as string));

  // Escape and Tab must work even on the first open, before a provider has replied.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/providers/anthropic/models", async route => {
    await held;
    await route.continue();
  });
  try {
    await button.press("Enter");
    await menu.getByText("Listing the models…").waitFor();
    await page.keyboard.press("Escape");
    expect(await menu.count()).toBe(0);
    expect(await focused()).toBe("model-button");
    await page.keyboard.press("ArrowDown");
    await menu.waitFor();
    await page.keyboard.press("Tab");
    expect(await menu.count()).toBe(0);
    expect(await focused()).not.toBe("model-button");
  } finally {
    release();
  }

  // The arrow keys open it from the button, with the session's own model in focus.
  await button.focus();
  await page.keyboard.press("ArrowDown");
  const current = await menu.getByRole("group", { name: "Anthropic" }).getByRole("menuitemradio", { checked: true }).locator(".label").textContent();
  const models = await names();
  const modelIds = await ids();
  // The focus moves to it once the models are listed.
  await page.waitForFunction("document.activeElement?.closest('.model-group') !== null");
  expect(await focused()).toBe(current);

  // Home and End go to the ends; the arrows step, and wrap around at either end.
  await page.keyboard.press("Home");
  expect(await focused()).toBe(models[0]!);
  await page.keyboard.press("ArrowDown");
  expect(await focused()).toBe(models[1]!);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  const last = await focused();
  await page.keyboard.press("End");
  expect(await focused()).toBe(last);
  await page.keyboard.press("ArrowDown");
  expect(await focused()).toBe(models[0]!);

  // Escape closes it and gives the button the focus back; nothing was switched.
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  expect(await focused()).toBe("model-button");
  expect(box.records()[0]!.some((event) => event.type === "model_changed")).toBe(false);

  // Enter picks the model in focus: the session switches, and the button says so, by its id as the head and the tab do.
  await page.keyboard.press("ArrowUp");
  await menu.waitFor();
  await page.keyboard.press("Home");
  // (The first model listed is not the one the session started on.)
  expect(models[0]).not.toBe(current);
  const target = 0;
  await page.keyboard.press("Enter");
  await menu.waitFor({ state: "detached" });
  await button.filter({ hasText: modelIds[target]! }).waitFor();
  expect(box.records()[0]!.filter((event) => event.type === "model_changed")).toHaveLength(1);
  expect(await focused()).toBe("model-button");

  // Space picks too, with no wait between the keys: the menu has the focus as soon as it is open.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await menu.waitFor({ state: "detached" });
  await button.filter({ hasText: modelIds[1]! }).waitFor();
  expect(box.records()[0]!.filter((event) => event.type === "model_changed")).toHaveLength(2);
  await page.keyboard.press("ArrowDown");
  await menu.waitFor();
  await page.keyboard.press("Tab");
  await menu.waitFor({ state: "detached" });
  expect(await focused()).not.toBe("model-button");
}, 60_000);

test("only the panes scroll: the page stays put with a long conversation scrolled back to its start", async () => {
  const long = (end: string) => ({ chunks: ["Every memory should include:\n\n" + Array.from({ length: 40 }, (_, i) => `- Point ${i}.`).join("\n") + "\n\n" + end], usage: { input: 10, output: 2 } });
  fake.script(long("End one."), long("End two."));
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const id = await startByApi();
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  for (const [text, end] of [["one", "End one."], ["two", "End two."]]) {
    await page.getByLabel("Message").fill(text!);
    await page.getByLabel("Message").press("Enter");
    await page.locator("#live").getByText(end!).waitFor();
  }
  // Read from the start: the later messages are below the view's fold.
  await page.evaluate("(live => { live.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -live.scrollTop })); live.scrollTop = 0; })(document.getElementById('live'))");
  // The hidden "you" and "model" labels stay inside the view, so the page has nothing to scroll (0.4.7).
  expect(await page.evaluate("document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight")).toBe(0);
  const live = page.locator("#live");
  await live.hover();
  await page.mouse.wheel(0, 2000);
  await page.waitForFunction(() => (globalThis as any).document.querySelector("#live").scrollTop > 0);
  expect(await page.evaluate("window.scrollY")).toBe(0);
});

test("a delayed model acknowledgement keeps Send disabled and preserves the draft until an explicit send", async () => {
  fake.script({ chunks: ["Received."] });
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const id = await startByApi();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const switching = page.waitForRequest(request => request.url().endsWith("/model") && request.method() === "POST");
  await page.route("**/api/sessions/*/model", async route => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const thinking = page.getByRole("combobox", { name: "Thinking level" });
  await input.fill("keep this draft");
  try {
    await thinking.focus();
    await page.keyboard.press("End");
    await switching;
    await page.locator(".model-button", { hasText: "Choosing" }).waitFor();
    expect(await send.isDisabled()).toBe(true);
    expect(await thinking.evaluate((el: any) => el === el.ownerDocument.activeElement)).toBe(true);
    await page.keyboard.press("ArrowUp");
    await input.press("Enter");
    expect(await input.inputValue()).toBe("keep this draft");
    expect(fake.requests.length).toBe(0);
  } finally {
    release();
  }
  await send.and(page.locator(":enabled")).waitFor();
  expect(await thinking.inputValue()).toBe("high");
  expect(await input.evaluate((el: any) => el === el.ownerDocument.activeElement)).toBe(true);
  expect(await input.inputValue()).toBe("keep this draft");
  expect(fake.requests.length).toBe(0);
  await input.press("Enter");
  await page.locator("#live").getByText("Received.").waitFor();
  expect(fake.requests.length).toBe(1);
  expect(box.records()[0]!.filter(e => e.type === "model_changed").at(-1)).toMatchObject({ thinking: "high" });
}, 30_000);

test("an off-only model shows Off before and during a reply", async () => {
  fake.script({ chunks: ["Working without reasoning", "."], holdLast: true });
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const id = await startByApi("ask", "claude-3-5-haiku-20241022");
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  const effort = page.getByTitle("Thinking level · Off");
  const composer = page.locator(".composer-box");
  await effort.waitFor();
  expect(await composer.getAttribute("data-effort")).toBe("off");
  await page.getByLabel("Message").fill("hello");
  await page.getByLabel("Message").press("Enter");
  await page.locator("#live").getByText("Working without reasoning").waitFor();
  expect(await effort.isVisible()).toBe(true);
  expect(await composer.getAttribute("data-effort")).toBe("off");
  fake.release();
}, 30_000);

test("the composer splits the model menu: a thinking level to click or arrow through, a context window only when there are two, the footer's one context figure after a request; none switch while a turn runs", async () => {
  fake.script({ chunks: ["Hello."], usage: { input: 1200, output: 20, cacheRead: 3000 } }, { chunks: ["Still going", " on."], holdLast: true });
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const id = await startByApi();
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  await page.getByLabel("Message").waitFor();

  // The model button names the model alone; the level is its own control, the session's level checked.
  const thinking = page.getByRole("combobox", { name: "Thinking level" });
  expect(await page.locator(".model-button").textContent()).not.toContain("·");
  // One context window: nothing to choose, so no control. No request yet: no context figure.
  expect(await page.getByRole("radiogroup", { name: "Context window" }).count()).toBe(0);
  expect(await page.locator(".context-figure").count()).toBe(0);

  // A quiet single row, even at the width of a narrow session beside a drawer.
  const geometry = await page.locator(".composer-row").evaluate(row => {
    const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
    const mid = (selector: string) => box(selector).top + box(selector).height / 2;
    return {
      model: Math.abs(mid(".model-label") - mid(".model-button .caret")),
      thinking: Math.abs(mid(".thinking-control select") - mid(".thinking-control .caret")),
      row: Math.abs(mid(".model-button") - mid(".thinking-control select")),
      gap: box(".model-button .caret").left - box(".model-label").right,
    };
  });
  expect(geometry.model).toBeLessThanOrEqual(1);
  expect(geometry.thinking).toBeLessThanOrEqual(1);
  expect(geometry.row).toBeLessThanOrEqual(1);
  expect(geometry.gap).toBeGreaterThanOrEqual(4);
  // The selected option may update before the server confirms the switch.
  const ready = page.getByRole("button", { name: "Send", exact: true }).and(page.locator(":enabled"));
  // A click picks a level: the session switches from the next message, and the control says so.
  await thinking.selectOption("high");
  await page.waitForFunction("document.querySelector('.thinking-control select')?.value === 'high'");
  await ready.waitFor();
  expect(box.records()[0]!.filter((event) => event.type === "model_changed").at(-1)).toMatchObject({ thinking: "high" });
  // The selector also works with the keyboard.
  await thinking.focus();
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction("document.querySelector('.thinking-control select')?.value === 'medium'");
  await ready.waitFor();

  expect(await thinking.evaluate((el: any) => el === el.ownerDocument.activeElement)).toBe(true);
  await page.keyboard.press("ArrowDown");
  await ready.waitFor();
  expect(await thinking.inputValue()).toBe("high");
  expect(await thinking.evaluate((el: any) => el === el.ownerDocument.activeElement)).toBe(true);

  // The label stays visible while editing is locked; focus remains distinct from the tint.
  await page.getByLabel("Message").fill("hello");
  await page.getByLabel("Message").press("Enter");
  await page.locator("#live").getByText("Hello.").waitFor();
  // The turn ended: the level is back.
  await thinking.waitFor();
  await page.getByLabel("Message").fill("more");
  await page.getByLabel("Message").press("Enter");
  await page.locator("#live").getByText("Still going").waitFor();
  const effort = page.getByTitle("Thinking level · High");
  expect(await effort.isVisible()).toBe(true);
  expect(await effort.textContent()).toBe("Thinking level: High");
  const composer = page.locator(".composer-box");
  await page.getByLabel("Message").focus();
  expect(await composer.evaluate(el => el.ownerDocument.defaultView!.getComputedStyle(el).outlineWidth)).toBe("2px");
  const [highBorder, offBorder] = await composer.evaluate(el => {
    const view = el.ownerDocument.defaultView!;
    const probe = el.ownerDocument.createElement("div");
    probe.className = "composer-box";
    probe.dataset.effort = "off";
    el.append(probe);
    const colors = [view.getComputedStyle(el).borderTopColor, view.getComputedStyle(probe).borderTopColor];
    probe.remove();
    return colors;
  });
  expect(highBorder).not.toBe(offBorder);
  expect(await thinking.count()).toBe(0);
  expect(await page.locator(".composer-box").getAttribute("data-effort")).toBe("high");
  fake.release();
  await thinking.waitFor();
  // The context once in the footer (critique live#5): the Working Line's figure, not a second meter in the composer.
  const figure = page.locator(".live-foot .context-figure");
  await figure.waitFor();
  expect(await figure.count()).toBe(1);
  expect(await figure.textContent()).toMatch(/^context \d+%$/);
  expect(await figure.getAttribute("title")).toMatch(/ of 200,000\. Opens Usage\.$/);
  // A click opens the drawer on Usage, where the turns and their parts are.
  await figure.click();
  await page.locator(".drawer-tabs").locator("#analysis-view:has(option[value=usage]:checked)").waitFor();
}, 60_000);

test("a session's header shows its project files and its permission level; yolo is the default, no level is offered, and calls run unasked", async () => {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ model: "claude-sonnet-4-5" }));
  writeFileSync(join(box.work, ".quartermaster", "APPEND_SYSTEM.md"), "Project note.");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_y1", name: "shell", input: { command: "Write-Output 'unasked'" } } },
    { chunks: ["Ran it unasked."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder", { exact: true }).waitFor();
  // With nothing chosen, Model waits for a provider and Start says what it needs.
  await page.getByLabel("Provider").selectOption("");
  const start = page.getByRole("button", { name: "Start", exact: true });
  expect(await page.getByLabel("Model").isDisabled()).toBe(true);
  expect(await page.getByLabel("Model").textContent()).toBe("choose a provider first");
  expect(await start.isDisabled()).toBe(true);
  expect(await page.locator("#start-missing").textContent()).toBe("Choose a provider to start.");
  await page.getByLabel("Provider").selectOption("anthropic");
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  await page.getByLabel("Project folder", { exact: true }).fill("");
  expect(await page.locator("#start-missing").textContent()).toBe("Choose a project folder to start.");
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  // Start waits for the folder check (#109), then says where the session runs.
  await page.locator("#work-place", { hasText: `Runs in ${box.work}` }).waitFor();
  expect(await start.isEnabled()).toBe(true);
  expect(await page.locator("#start-missing").count()).toBe(0);
  // The level is said, not chosen (ADR-0032).
  expect(await page.locator("#start-permissions").textContent()).toBe("Edits and commands run without asking.");
  expect(await page.locator("#new-session-form [name=permissionLevel]").count()).toBe(0);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Message").waitFor();

  expect(await page.locator("#permission-level").textContent()).toBe("Permission level yolo: every write, edit and command runs without asking.");
  expect(await page.locator("#project-files").textContent()).toBe("project files applied: .quartermaster/config.json, .quartermaster/APPEND_SYSTEM.md");

  await page.getByLabel("Message").fill("run it");
  await page.getByLabel("Message").press("Enter");
  const live = page.locator("#live");
  await live.getByText("Ran it unasked.").waitFor();
  await page.keyboard.press("Control+o");
  expect(await live.locator(".card[data-tool='shell'] pre.output").textContent()).toBe("unasked");
  expect(await page.getByRole("button", { name: "Allow", exact: true }).count()).toBe(0);
  const record = readFileSync(box.recordFiles().at(-1)!, "utf8");
  expect(record).toContain('"permissionLevel":"yolo"');
  expect(record).toContain('"how":"yolo"');

  // The past view of the ended session says the same; an "ask" session says its level plainly, and a folder with no project files lists none.
  await page.getByRole("button", { name: "Session menu" }).click();
  await page.getByRole("button", { name: "End session", exact: true }).click();
  await page.getByRole("group", { name: "End session?" }).getByRole("button", { name: "Yes" }).click();
  // Attached: the live session-end line folds into the finished turn (ADR-0017).
  await live.getByText("session ended").first().waitFor();
  const yolo = basename(box.recordFiles().at(-1)!, ".jsonl");
  const asked = await startByApiIn(join(box.work, "plain"));
  await page.goto(core.open);
  await item(yolo).getByRole("link").click();
  await page.locator(`h2[data-conversation="${yolo}"]`).waitFor();
  expect(await page.locator("#permission-level").textContent()).toContain("Permission level yolo");
  expect(await page.locator("#project-files").textContent()).toContain(".quartermaster/APPEND_SYSTEM.md");
  await item(asked).getByRole("link").click();
  await page.getByLabel("Message").waitFor();
  expect(await page.locator("#permission-level").textContent()).toBe("Permission level ask");
  expect(await page.locator("#project-files").count()).toBe(0);
}, 60_000);

/** Start an "ask" session in a new empty folder through the API. */
async function startByApiIn(folder: string): Promise<string> {
  mkdirSync(folder, { recursive: true });
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: folder, permissionLevel: "ask" });
  expect(response.status).toBe(201);
  return ((await response.json()) as any).id;
}

test("a session's header lists the extensions it loaded (milestone five, ticket 01)", async () => {
  const folder = join(box.work, "extended");
  mkdirSync(join(folder, ".quartermaster", "extensions"), { recursive: true });
  writeFileSync(
    join(folder, ".quartermaster", "extensions", "noter.ts"),
    'export default (qm: any) => qm.registerCommand("note", { description: "A note", run: () => "noted" });\n',
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const id = await startByApiIn(folder);
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  await page.getByLabel("Message").waitFor();
  expect(await page.locator("#extensions").textContent()).toBe("Extensions: retro (built in), tasks (built in), noter (project)");
  expect(await page.locator("#project-files").textContent()).toContain(".quartermaster/extensions/noter.ts");
}, 30_000);

test("the drawer shows Proposals when no session is shown, and the tab picked otherwise", () => {
  expect(shownTab("usage", undefined)).toBe("proposals");
  expect(shownTab("inspector", "20261212-014514-868ee7")).toBe("inspector");
});

test("a request's bar is against the largest request, and never thinner than a visible tick", () => {
  expect(fillPercent(9300, 9300, 6)).toBe(100);
  expect(fillPercent(7200, 9300, 6)).toBeCloseTo(77.4, 1);
  expect(fillPercent(10, 9300, 6)).toBe(6);
  expect(fillPercent(0, 9300, 6)).toBe(0);
  expect(fillPercent(5, 0, 6)).toBe(0);
});

test("a stacked bar leaves out a kind too small to see, rather than draw a sliver", () => {
  const tokens = { system_prompt: 3000, tool_definitions: 6000, user_message: 118, model_reply: 0 };
  const kinds = ["system_prompt", "tool_definitions", "user_message", "model_reply"] as const;
  expect(shownSegments(kinds, tokens, 9118, 3).map((s) => s.key)).toEqual(["system_prompt", "tool_definitions"]);
  expect(shownSegments(kinds, tokens, 9118, 0.5).map((s) => s.key)).toEqual(["system_prompt", "tool_definitions", "user_message"]);
});

test("closing a tab protects the unsent draft until explicit discard", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const id = await startByApi();
  await item(id).getByRole("link").click();
  const input = page.getByLabel("Message", { exact: true });
  await input.fill("  keep this draft  ");
  const close = page.locator(`#tabs [data-session="${id}"] .close`);
  await close.click();
  const dialog = page.getByRole("dialog", { name: "Discard unsent draft?" });
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  expect(await input.inputValue()).toBe("  keep this draft  ");
  await close.click();
  await dialog.getByText("Keep editing").click();
  expect(await input.inputValue()).toBe("  keep this draft  ");
  await close.click();
  await dialog.getByText("Discard and close").click();
  await tab(id).waitFor({ state: "detached" });
  expect(fake.requests).toHaveLength(0);
});

test("refresh with three running sessions keeps tabs, streams and drafts", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const id = await startByApi();
    ids.push(id);
    await item(id).getByRole("link").click();
    await tab(id).waitFor();
    await page.getByLabel("Message").fill("draft " + i);
  }
  for (const key of ["F5", "Control+r"]) {
    const refreshed = page.waitForResponse(r => r.url().endsWith("/api/sessions/events"));
    await page.keyboard.press(key);
    expect((await refreshed).status()).toBe(200);
    expect(await page.locator("#tabs [aria-pressed]").count()).toBe(3);
    expect(await page.getByText("Loading sessions…").count()).toBe(0);
  }
  for (const [i, id] of ids.entries()) {
    await tab(id).click();
    expect(await page.getByLabel("Message").inputValue()).toBe("draft " + i);
    expect(asked.filter(req => req === "GET /api/sessions/" + id + "/events")).toHaveLength(1);
  }
}, 45000);

test("opening a session keeps an expanded turn, catches up and fetches each report once", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const id = await startByApi();
  const base = "/api/sessions/" + id;
  const finished = async (reply: string) => {
    const sent = fake.requests.length;
    fake.script({ chunks: [reply], holdLast: true, usage: { input: 80, output: 8 } });
    expect((await post(base + "/messages", { text: "send " + reply })).status).toBe(202);
    await item(id).locator(".status", { hasText: "running" }).waitFor();
    while (fake.requests.length === sent) await Bun.sleep(10);
    fake.release();
    await item(id).locator(".status", { hasText: "idle" }).waitFor();
  };
  await finished("one");
  const gate = Promise.withResolvers<void>();
  await page.route("**" + base + "/events", async route => {
    await gate.promise;
    await route.continue();
  });
  const context = page.waitForResponse(r => r.url().endsWith(base + "/context"));
  const verdict = page.waitForResponse(r => r.url().endsWith(base + "/verdict"));
  const first = page.locator("#live details.worked").first();
  try {
    await item(id).getByRole("link").click();
    await first.locator("> summary").click();
    await finished("two");
  } finally {
    gate.resolve();
  }
  await Promise.all([context, verdict]);
  await page.locator("#live .reply").getByText("two", { exact: true }).waitFor();
  expect(await page.locator("#live .turn").count()).toBe(2);
  expect(await first.getAttribute("open")).not.toBeNull();
  for (const path of ["/context", "/verdict"]) {
    expect(asked.filter(request => request === "GET " + base + path)).toHaveLength(1);
  }
}, 45_000);

test("Usage distinguishes retry attempts from replies and preserves missing usage", async () => {
  fake.script(
    failure({ status: 529, errorType: "overloaded_error", errorMessage: "Try again" }),
    { chunks: ["Recovered."], usage: { input: 500, output: 20, cacheRead: 120, cacheWrite: 40 } },
  );
  const result = await box.run(SONNET, "review the draft\n", { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "1" });
  expect(result.code).toBe(0);
  expect(fake.requests.length).toBe(2);
  const id = basename(box.recordFiles()[0]!, ".jsonl");
  core = await serve(box);
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  await page.getByRole("button", { name: "Tools panel" }).click();
  await page.locator("#analysis-view").selectOption("usage");
  await page.setViewportSize({ width: 410, height: 800 });
  const coverage = page.locator("#drawer .price-coverage.partial");
  await coverage.locator("summary").click();
  expect(await coverage.locator("summary").textContent()).toBe("1 priced reply · 1 failed request");
  const text = await coverage.innerText();
  expect(text).toContain("680 of 680 tokens");
  expect(text).toContain("2 requests · 1 retry");
  const bytes = fake.requests.reduce((total, request) => total + request.bytes.byteLength, 0);
  expect(text).toContain(bytes.toLocaleString("en-US") + " bytes sent");
  expect(text).toContain("No usage reported for 1 failed request");
  expect(await coverage.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  const profile = page.locator("#drawer .output-details");
  await profile.locator("summary").click();
  await profile.getByText("Failed requests · 1 · Retries scheduled · 1").waitFor();
  expect(await profile.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  if (process.env.QM_RETRY_SHOT) await page.locator("#drawer").screenshot({ path: process.env.QM_RETRY_SHOT });
}, 45_000);

test("auto-continue keeps one conversation, its earlier messages and the unsent draft", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const a = await startByApi();
  await item(a).getByRole("link").click();
  const draft = "  Check this before continuing.\nKeep the whitespace.  ";
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  fake.script(
    { chunks: ["Working", " on it."], holdLast: true, usage: { input: 120_000, output: 10 } },
    { chunks: ["## Goal\nUpdate the menu.\n\n## Next steps\nCheck the keyboard."] },
    { chunks: ["Resumed the menu work."] },
  );
  await input.fill("Update the menu");
  await input.press("Enter");
  await page.locator("#live").getByText("Working", { exact: true }).waitFor();
  await input.fill(draft);
  fake.release();
  await page.locator("#live").getByText("Resumed the menu work.").waitFor();
  const b = (await page.locator("#tabs .current").getAttribute("data-session"))!;
  expect(b).not.toBe(a);
  await page.locator("#live").getByText("Update the menu", { exact: true }).waitFor({ timeout: 4000 });
  expect(await tab(a).count()).toBe(0);
  expect(await item(a).count()).toBe(0);
  expect(await page.locator("#tabs .tab").count()).toBe(1);
  expect(await page.locator("#tabs .tab-title").innerText()).toBe("Update the menu");
  expect(await page.locator("#live").innerText()).not.toContain("Check the keyboard.");
  expect(await page.locator("#handoff-panel").count()).toBe(0);
  expect(await input.inputValue()).toBe(draft);
  expect(fake.requests.length).toBe(3);
  // The UI shows both sessions, but the new request starts from the handoff alone.
  const resumed = fake.requests[2]!.json.messages;
  expect(resumed).toHaveLength(1);
  expect(resumed).toMatchObject([{ role: "user" }]);
  expect(JSON.stringify(resumed)).toContain("Check the keyboard.");
  expect(JSON.stringify(resumed)).not.toContain("Working on it.");
  expect(await page.locator(".session-heading").textContent()).toBe("Update the menu");
  expect(JSON.stringify(fake.requests.map(r => r.json))).not.toContain("Keep the whitespace.");
}, 30_000);

test("the selected session stays visible as space changes and tabs support keyboard navigation", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.setViewportSize({ width: 1120, height: 800 });
  await page.goto(core.open);
  const ids: string[] = [];
  for (const title of ["Fix the menu", "Check the toolbar", "Review the shortcut", "Document the keyboard flow"]) {
    const id = await startByApi();
    ids.push(id);
    fake.script({ chunks: ["Done."] });
    await item(id).getByRole("link").click();
    const input = page.getByLabel("Message", { exact: true });
    await input.fill(title);
    await input.press("Enter");
    await page.locator("#live").getByText("Done.", { exact: true }).waitFor();
    await item(id).getByText(title, { exact: true }).waitFor();
  }
  const first = tab(ids[0]!);
  const last = tab(ids.at(-1)!);
  const inView = () => page.locator("#tabs").evaluate(strip => {
    const outer = strip.getBoundingClientRect();
    const active = strip.querySelector(".current")!.getBoundingClientRect();
    return active.left >= outer.left - 1 && active.right <= outer.right + 1;
  });
  const settle = () => page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))");
  await page.locator("#drawer-toggle").click();
  await page.locator("#drawer").waitFor();
  await settle();
  if (process.env.QM_TAB_PROOF) await page.screenshot({ path: process.env.QM_TAB_PROOF });
  expect(await inView()).toBe(true);
  expect(await last.textContent()).toContain("Document the keyboard flow");
  await page.locator("#drawer-toggle").click();
  for (const width of [1024, 720, 410, 360]) {
    await page.setViewportSize({ width, height: 750 });
    await settle();
    expect(await inView()).toBe(true);
    // A tab scrolled out of the strip never widens the page.
    expect(await page.evaluate("document.documentElement.scrollWidth - innerWidth")).toBe(0);
  }
  const picker = page.getByRole("combobox", { name: "Switch open session" });
  await picker.selectOption(ids[1]!);
  await settle();
  expect(await tab(ids[1]!).getAttribute("aria-pressed")).toBe("true");
  expect(await inView()).toBe(true);
  await picker.selectOption(ids.at(-1)!);
  await settle();
  await last.focus();
  await page.keyboard.press("ArrowRight");
  await settle();
  expect(await first.evaluate(el => el.matches(":focus") && el.getAttribute("aria-pressed") === "true")).toBe(true);
  expect(await inView()).toBe(true);
  await page.keyboard.press("End");
  await settle();
  expect(await last.evaluate(el => el.matches(":focus") && el.getAttribute("aria-pressed") === "true")).toBe(true);
  expect(await inView()).toBe(true);
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowLeft");
  expect(await last.evaluate(el => el.matches(":focus"))).toBe(true);
  expect(await page.locator("#tabs [aria-pressed]").evaluateAll(all => all.filter(t => t.tabIndex === 0).length)).toBe(1);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.locator(`h2[data-conversation="${ids[2]}"]`).waitFor();
  expect(await tab(ids[2]!).evaluate(el => el.matches(":focus"))).toBe(true);
  expect(fake.requests.length).toBe(4);
}, 30_000);

test("steering during automatic handoff reaches the resumed chief without exposing the drafting prompt", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const a = await startByApi();
  await item(a).getByRole("link").click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  fake.script(
    { chunks: ["First response."], usage: { input: 120000, output: 10 } },
    { chunks: ["Internal draft", " for continuity."], holdLast: true },
    { chunks: ["New direction taken."] },
  );
  await input.fill("Start here");
  await input.press("Enter");
  await page.getByText("Continuing your conversation…").waitFor({ timeout: 5000 });
  expect(await page.locator("#live").innerText()).not.toContain("Internal draft");
  await page.locator(`#tabs [data-session="${a}"] .close`).click();
  // Reopen from the HTTP snapshot first. The event stream can arrive after a keypress.
  const resume = Promise.withResolvers<void>();
  await page.route("**/sessions/" + a + "/events", async route => {
    await resume.promise;
    await route.continue();
  }, { times: 1 });
  await item(a).getByRole("link").click();
  await page.getByText("Continuing your conversation…").waitFor({ timeout: 5000 });
  expect(await page.locator("#live").innerText()).not.toContain("Internal draft");
  expect(await page.locator("#live").innerText()).not.toContain("Handoff requested by Quartermaster");
  const sent = page.waitForRequest(r => r.method() === "POST" && r.url().includes("/sessions/" + a + "/"));
  try {
    await input.fill("Use local fixtures");
    await input.press("Control+Enter");
    expect(new URL((await sent).url()).pathname).toBe("/api/sessions/" + a + "/queue");
  } finally {
    resume.resolve();
  }
  await page.locator("#queue .chip").waitFor({ timeout: 10_000 });
  fake.release();
  await page.locator("#live").getByText("New direction taken.").waitFor({ timeout: 6000 });
  expect(JSON.stringify(fake.requests[1]!.json.messages)).not.toContain("Use local fixtures");
  expect(JSON.stringify(fake.requests[2]!.json.messages)).toContain("Use local fixtures");
  expect(await page.locator("#tabs .tab").count()).toBe(1);
  expect(await page.locator("#live").innerText()).not.toContain("Internal draft");
}, 30000);

for (const stale of [false, true]) test("consecutive automatic handoffs preserve the draft with a " + (stale ? "stale" : "delayed") + " session response", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const a = await startByApi();
  await item(a).getByRole("link").click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const full = { input: 120000, output: 10 };
  fake.script(
    { chunks: ["Initial", " reply"], holdLast: true, usage: full },
    { chunks: ["First summary"] },
    { chunks: ["Intermediate reply"], usage: full },
    { chunks: ["Second summary"] },
    { chunks: ["Latest reply"] },
  );
  await input.fill("Review the menu");
  await input.press("Enter");
  await page.locator("#live").getByText("Initial", { exact: true }).waitFor();
  await input.fill("Keep my draft");
  await page.route(/\/api\/sessions\/[^/]+$/, async route => {
    const until = Date.now() + 4000;
    while (fake.requests.length < 5 && Date.now() < until) await Bun.sleep(10);
    if (!stale) return route.continue();
    // Simulate a GET that left the server just before the second session ended.
    const response = await route.fetch();
    const body = await response.json();
    body.session.status = "running";
    delete body.session.endReason;
    await route.fulfill({ response, json: body });
  }, { times: 1 });
  fake.release();
  await page.locator("#live").getByText("Latest reply").waitFor({ timeout: 7000 });
  expect(await input.inputValue()).toBe("Keep my draft");
  expect(await page.locator("#tabs .tab").count()).toBe(1);
  await page.getByRole("button", { name: "Show earlier messages" }).click();
  await page.locator("#live").getByText("Initial reply").waitFor({ timeout: 3000 });
  expect(await page.locator("#live").innerText()).not.toContain("summary");
  expect(fake.requests).toHaveLength(5);
}, 20000);

test("pin and rename sidebar sessions and folders without touching a live draft", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const id = await startByApi();
  await startByApi();
  const row = item(id);
  await row.getByRole("link").click();
  const draft = page.locator("#composer textarea");
  await draft.fill("unsent note");
  const edit = async (kind: string, name: string) => {
    await (kind === "session" ? row : page.locator("#sidebar .folder-actions").first()).locator(".sidebar-icon").click();
    await (kind === "session" ? row : page.locator("#sidebar")).getByRole("button", { name: `Rename ${kind}` }).click();
    const input = page.getByRole("dialog").getByRole("textbox");
    await input.fill(name);
    await input.press("Enter");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
  };
  await edit("session", "Release checklist");
  await edit("folder", "Desktop app");
  await row.locator(".sidebar-icon").click();
  await row.getByRole("button", { name: "Pin session" }).click();
  const pinned = page.locator("#sidebar .pinned-sessions");
  await pinned.getByText("Release checklist").waitFor();
  expect(await draft.inputValue()).toBe("unsent note");
  expect(await tab(id).textContent()).toContain("Release checklist");
  expect(await row.count()).toBe(1);
  await page.goto(core.open);
  await pinned.getByText("Release checklist").waitFor();
  await page.getByRole("searchbox").fill("Desktop app");
  await row.locator(".sidebar-icon").click();
  await row.getByRole("button", { name: "Unpin session" }).click();
  await page.locator("#sidebar details.folder").getByText("Release checklist").waitFor();
  await page.getByRole("searchbox").fill("");
  await edit("session", "");
  await edit("folder", "");
  expect(await row.textContent()).not.toContain("Release checklist");
  expect(await page.locator("#sidebar .folder-name").textContent()).not.toBe("Desktop app");
}, 30000);

test("a failed sidebar rename does not hide an overlapping successful pin", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const id = await startByApi();
  const row = item(id);
  const pinCommitted = Promise.withResolvers<number>();
  const release = Promise.withResolvers<void>();
  let failRename = true;
  await page.route("**/api/sidebar", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const { kind } = route.request().postDataJSON();
    if (kind === "pin") {
      const response = await route.fetch();
      pinCommitted.resolve(response.status());
      await release.promise;
      return route.fulfill({ response });
    }
    if (kind === "session" && failRename) {
      await release.promise;
      return route.fulfill({ status: 500, json: { error: "Rename failed" } });
    }
    return route.continue();
  });

  const dialog = page.getByRole("dialog", { name: "Rename session" });
  const input = dialog.getByRole("textbox");
  try {
    await row.locator(".sidebar-icon").click();
    await row.getByRole("button", { name: "Pin session" }).click();
    expect(await pinCommitted.promise).toBe(200);
    expect((await core.json("/api/sidebar")).pins).toEqual([id]);
    await row.locator(".sidebar-icon").click();
    await row.getByRole("button", { name: "Rename session" }).click();
    await input.fill("Release checklist");
    await input.press("Enter");
    // The rename was submitted while the committed pin's response was still held.
    await dialog.locator('button[type="submit"]:disabled').waitFor();
  } finally {
    release.resolve();
  }

  await dialog.getByRole("alert").getByText("Rename failed").waitFor({ timeout: 5000 });
  expect(await input.inputValue()).toBe("Release checklist");
  expect((await core.json("/api/sidebar")).sessions).toEqual({});
  const pinned = page.getByRole("region", { name: "Pinned sessions" });
  await pinned.getByRole("button", { name: "Unpin session" }).waitFor({ timeout: 5000 });

  failRename = false;
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await pinned.getByRole("link", { name: "Release checklist" }).waitFor();
  expect(await core.json("/api/sidebar")).toEqual({ pins: [id], sessions: { [id]: "Release checklist" }, folders: {} });
}, 30000);

test("a first run with no provider asks for that alone; connected, its buttons keep a gap and a common left edge at every width", async () => {
  await box.run(["logout", "anthropic"]);
  core = await serve(box);
  await page.goto(core.open);
  const connect = page.locator(".session-welcome button");
  await connect.first().waitFor();
  expect(await connect.allTextContents()).toEqual(["Connect a provider"]);
  await connect.click();
  await page.getByRole("button", { name: "Back to new session" }).waitFor();
  await core.stop();

  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  core = await serve(box);
  await page.goto(core.open);
  const buttons = page.locator(".session-welcome button");
  await buttons.first().waitFor();
  for (const width of [1280, 660, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const boxes = await buttons.evaluateAll((all) => all.map((b) => {
      const { left, right, top, bottom } = b.getBoundingClientRect();
      return { left, right, top, bottom };
    }));
    expect(boxes).toHaveLength(2);
    for (const [i, b] of boxes.entries()) {
      const before = boxes[i - 1];
      if (!before) continue;
      if (b.top < before.bottom) expect(b.left - before.right).toBeGreaterThanOrEqual(8);
      else {
        expect(b.left).toBeCloseTo(boxes[0]!.left, 0);
        expect(b.top - before.bottom).toBeGreaterThanOrEqual(8);
      }
    }
  }
});
