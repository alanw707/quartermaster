import { DEFAULT_APPEARANCE } from "../src/appearance.ts";
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Served } from "./harness.ts";

test("daily totals span projects, include cached tokens and load the agent report only on demand", async () => {
  expect(statSync(join(import.meta.dir, "../ui/command-center.css")).size).toBeLessThan(40_000);
  const box = sandbox();
  const browser = await chromium.launch({ channel: "msedge" });
  let core: Served | undefined;
  try {
    const dir = join(box.home, "sessions");
    mkdirSync(dir, { recursive: true });
    const now = Date.now();
    for (const [i, id] of ["one", "two", "worker", "yesterday"].entries()) {
      const events = [
        { type: "session_start", sessionId: id, cwd: join(box.work, id), provider: "test", model: "a",
          ...(i === 2 ? { agent: { name: "developer" } } : i === 0 ? { bot: "quartermaster" } : {}) },
        ...(i === 2 ? [{ type: "started_from", kind: "brief", chief: "one", access: "write", job: 1, toolCallId: "call" }] : []),
        { type: "turn_usage", turn: 1, provider: "test", model: "a", requests: 1, cost: i === 2 ? null : { provider: "test", unit: i ? "credits" : "USD", amount: 2 },
          tokens: { input: 10, output: 3, cacheRead: 5, cacheWrite: 2 } },
        ...(i === 2 ? [{ type: "worker_report", changedFiles: 1, text: "private report" }] : []),
        { type: "session_end", reason: i === 2 ? "reported" : "user_exit" },
      ];
      writeFileSync(join(dir, id + ".jsonl"), events.map((e, seq) => JSON.stringify({
        time: new Date(now - (i === 3 ? 48 * 3600000 : 0)).toISOString(), seq, ...e,
      })).join("\n") + "\n");
    }
    box.skipRebuildCheck("Synthetic index facts without request bodies.");
    core = await serve(box);
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    let reports = 0;
    page.on("request", r => { if (r.url().endsWith("/command-center/agents")) reports++; });
    await page.goto(core.open);
    await page.getByRole("button", { name: "App menu" }).click();
    await page.getByRole("link", { name: "Command center" }).click();
    await page.locator('.cc-usage[title^="60 tokens"]').waitFor();
    expect(reports).toBe(0);
    const theme = async (mode: "light" | "dark", accent: string) => {
      await page.evaluate(look => {
        const bus = new (globalThis as any).BroadcastChannel("qm-appearance");
        bus.postMessage(look);
        bus.close();
      }, {...DEFAULT_APPEARANCE, mode, accent, design:"watch"});
      await page.locator("html[data-mode=" + mode + "][data-design=watch][data-accent]").waitFor();
      return page.locator(".cc").evaluate(el => {
        const style = (globalThis as any).getComputedStyle;
        return [style(el).backgroundColor, style(el.ownerDocument.body).backgroundColor,
          style(el.querySelector(".cc-globe canvas")).borderTopColor, style(el.querySelector(".cc-top h2")).color];
      });
    };
    const day = await theme("light", "#863867");
    const night = await theme("dark", "#227744");
    expect(day[0]).toEqual(day[1]);
    expect(night[0]).toEqual(night[1]);
    expect(day[0]).not.toBe(night[0]);
    expect(day[2]).not.toBe(night[2]);
    expect(day[3]).not.toBe(night[3]);
    const totals = await (await core.api("/api/command-center")).json() as { costs: { unit: string; amount: number }[]; unpriced: number };
    expect(totals.unpriced).toBe(1);
    expect(totals.costs.map(c => [c.unit, c.amount]).sort()).toEqual([["USD", 2], ["credits", 2]]);
    await page.getByRole("button", { name: "Agent usage" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("region", { name: "Lead usage" }).getByText(/20 tokens · Excludes workers/).waitFor();
    await dialog.getByText(/developer.*1 of 1 finished/).waitFor();
    expect(await dialog.innerText()).not.toContain("private report");
    expect(reports).toBe(1);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const activity = page.getByRole("button", {name:"Focus", exact:true});
    expect(await activity.getAttribute("aria-pressed")).toBe("false");
    const earlier = page.getByRole("button", {name:/Show earlier jobs/});
    await earlier.waitFor();
    expect(await page.locator(".cc-job").filter({hasText:"two"}).count()).toBe(0);
    await earlier.click();
    await page.locator(".cc-job").filter({hasText:"two"}).first().waitFor();
    await page.locator(".cc-job").filter({ hasText: "one" }).first().waitFor();

    // Reconnect through the application's refresh handler, without a new page.
    await page.route("**/api/sessions/events", route => route.abort(), { times: 1 });
    await page.route("**/api/command-center", route => route.fulfill({
      status: 503, json: { error: "Temporary index error" },
    }), { times: 1 });
    await page.keyboard.press("Control+r");
    await page.getByText("Connection lost. Reconnecting…", { exact: true }).waitFor();
    await page.getByText("Could not refresh activity", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByText("Could not refresh activity", { exact: true }).waitFor({ state: "hidden" });
    await page.locator('.cc-usage[title^="60 tokens"]').waitFor();
    expect(await activity.getAttribute("aria-pressed")).toBe("false");
    await page.locator(".cc-job").filter({hasText:"two"}).first().waitFor();
  } finally {
    await browser.close();
    await core?.stop();
    box.cleanup();
  }
}, 30000);

test("a worker reports progress while its chief has no open tab", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  const browser = await chromium.launch({ channel: "msedge" });
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script(
      { chunks: [], toolUse: { id: "dispatch", name: "delegate", input: { jobs: [{ title: "Check the notes", steps: ["Find notes", "Check dates"], brief: "Inspect the project documentation", access: "read" }] } } },
      { chunks: [], toolUse: { id: "list_notes", name: "ls", input: { path: ".", step: 1 } } },
      { chunks: ["Checking", " done"], holdLast: true },
      { chunks: ["All done"] },
    );
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_NO_BROWSER: "1" });
    const post = (path: string, body: unknown) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const page = await browser.newPage();
    await page.goto(core.open);
    await page.getByRole("button", { name: "App menu" }).click();
    await page.getByRole("link", { name: "Command center" }).click();
    const start = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
    expect(start.status).toBe(201);
    const { id } = await start.json() as { id: string };
    await page.getByRole("complementary", {name:"Activity"}).waitFor();
    await page.locator(".cc-job").first().waitFor();
    expect((await post(`/api/sessions/${id}/messages`, { text: "delegate" })).status).toBe(202);
    const writing = page.locator(".cc-job small", { hasText: "Writing" });
    await writing.waitFor({ timeout: 10000 });
    expect(await page.locator("#composer").count()).toBe(0);
    expect(JSON.stringify(fake.requests[1])).toContain("1. Find notes");
    expect(JSON.stringify(fake.requests[1])).toContain('"step":{"type":"integer"}');
    expect(await page.locator(".cc-job", { hasText: "Check the notes" }).count()).toBe(1);
    await writing.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Stop this job" }).waitFor();
    fake.release();
    await writing.waitFor({ state: "hidden" });
    await dialog.getByText("Not checked", { exact: true }).waitFor({ timeout: 8000 });
    await dialog.getByText("Checking done", { exact: true }).first().waitFor();
    expect(await dialog.getByText("See every step", { exact: false }).isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "All work" }).click();
    await dialog.getByRole("searchbox").fill("no such job");
    await dialog.getByText("No matching work").waitFor();
    await dialog.getByRole("searchbox").fill("Check the notes");
    await dialog.locator(".cc-result").first().click();
    await dialog.getByText("Not checked", { exact: true }).waitFor({ timeout: 8000 });
    await dialog.getByText("← Back").click();
    await dialog.getByRole("searchbox").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Continue conversation" }).click();
    await page.locator(".cc-assigned").getByRole("button", { name: "Check the notes" }).click({ timeout: 7000 });
    await dialog.getByText("Not checked", { exact: true }).waitFor();
  } finally {
    fake.release();
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);

test("Command center notices a conversation in another process without refreshing or polling", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  const browser = await chromium.launch({ channel: "msedge" });
  let viewer: Served | undefined;
  let writer: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    const env = { QM_ANTHROPIC_BASE_URL: fake.url, QM_NO_BROWSER: "1" };
    viewer = await serve(box, env);
    writer = await serve(box, env);
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(viewer.open);
    await page.getByRole("button", { name: "App menu" }).click();
    await page.getByRole("link", { name: "Command center" }).click();
    await page.getByText("Ready when you are", { exact: true }).waitFor();
    const response = await writer.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work }) });
    expect(response.status).toBe(201);
    await page.getByRole("complementary", {name:"Activity"}).waitFor();
    const card = page.locator(".cc-job");
    await card.getByText("Running in another process").waitFor();
    await writer.stop();
    writer = undefined;
    await page.locator('.cc-job:not([data-state="working"])').waitFor();
    expect(fake.requests.length).toBe(0);
  } finally {
    await browser.close();
    await writer?.stop();
    await viewer?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
