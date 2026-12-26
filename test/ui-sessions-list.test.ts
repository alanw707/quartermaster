import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { openSettingsPage } from "./settings-navigation.ts";

/** The Sessions screen over records written by hand: what it hides stays findable. */

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ channel: "msedge" }); });
afterAll(async () => { await browser.close(); });

async function sessionsScreen(records: Record<string, { from?: object; asks?: string[] }>) {
  const box = sandbox();
  mkdirSync(join(box.home, "sessions"), { recursive: true });
  Object.entries(records).forEach(([id, { from, asks = [] }], day) => {
    const events = [{ type: "session_start", sessionId: id, cwd: box.work, provider: "anthropic", model: "claude-sonnet-4-5" },
      ...(from ? [{ type: "started_from", ...from }] : []),
      ...asks.map(typed => ({ type: "user_message", typed })), { type: "session_end", reason: "user_exit" }];
    writeFileSync(join(box.home, "sessions", id + ".jsonl"),
      events.map((e, seq) => JSON.stringify({ ...e, seq, time: `2026-01-0${day + 1}T00:00:0${seq}.000Z` })).join("\n") + "\n");
  });
  const core = await serve(box);
  const page = await browser.newPage();
  await page.goto(core.open);
  await page.locator("#home").click();
  return { page, done: async () => { await page.close(); await core.stop(); box.cleanup(); } };
}

const names = (page: import("playwright-core").Page) => page.locator("#sessions tbody .record-title").allTextContents();

test("workers, earlier parts and empty sessions are hidden but can be found", async () => {
  const { page, done } = await sessionsScreen({
    first: { asks: ["build the importer"] },
    second: { from: { sessionId: "first", autoContinueCount: 1 }, asks: ["## Goal\ncarry on importing"] },
    helper: { from: { kind: "brief", chief: "second", toolCallId: "t", job: 1, text: "## Brief\nread the parser" } },
    silent: {},
  });
  try {
    await page.locator("#sessions").waitFor();
    expect(await names(page)).toEqual(["build the importer"]);
    await page.getByRole("button", { name: "1 worker" }).click();
    expect(await names(page)).toEqual(["read the parser", "build the importer"]);
    await page.getByLabel("Filter session records").fill("carry on");
    expect(await names(page)).toEqual(["build the importer"]);
    await page.getByRole("link", { name: "an earlier part" }).waitFor();
    await page.getByLabel("Filter session records").fill("");
    await page.getByRole("button", { name: "Show 1 empty session" }).click();
    expect((await names(page)).length).toBe(2);
  } finally { await done(); }
});

test("a list of only empty sessions says so instead of showing a bare table", async () => {
  const { page, done } = await sessionsScreen({ silent: {} });
  try {
    await page.getByText("Only empty sessions so far.").waitFor();
    expect(await page.locator("#sessions").count()).toBe(0);
  } finally { await done(); }
});

test("conversations of one name are told apart by their latest message, and a row opens from anywhere on it", async () => {
  const { page, done } = await sessionsScreen({
    one: { asks: ["continue", "the menu still overlaps"] },
    two: { asks: ["continue", "why is startup slow?"] },
    three: { asks: ["fix the footer", "now the header"] },
  });
  try {
    await page.locator("#sessions").waitFor();
    // The Sessions table shows the latest message on its own line, so its names stay plain.
    expect(await names(page)).toEqual(["fix the footer", "continue", "continue"]);
    const side = (id: string) => page.locator(`#sidebar [data-session="${id}"] .title`);
    expect(await side("one").locator(".latest").textContent()).toBe("the menu still overlaps");
    expect(await side("two").locator(".latest").textContent()).toBe("why is startup slow?");
    expect(await side("three").textContent()).toBe("fix the footer");
    await page.locator("#sessions tbody tr").nth(1).locator("td").first().click();
    await page.locator('#exchange, [data-conversation="two"]').first().waitFor();
  } finally { await done(); }
});

test("a name with nothing said since is told apart by when it started, and a chain part by being one", async () => {
  const { page, done } = await sessionsScreen({
    one: { asks: ["continue"] },
    two: { asks: ["continue"] },
    first: { asks: ["build the importer"] },
    second: { from: { sessionId: "first", autoContinueCount: 1 }, asks: ["carry on"] },
  });
  try {
    await page.locator("#sessions").waitFor();
    const remove = (id: string) => page.locator(`#sidebar [data-session="${id}"] .delete-session`).getAttribute("aria-label");
    expect(await remove("one")).toMatch(/^Delete session: continue · \d{4}-/);
    expect(await remove("one")).not.toBe(await remove("two"));
    await page.locator("#sessions").getByRole("link", { name: "build the importer" }).click();
    await page.locator("#chain-links").getByRole("link", { name: /earlier part/ }).waitFor({ state: "attached" });
  } finally { await done(); }
});

test("advice about several sessions lists them, the first five in sight and the rest behind a count", async () => {
  const ids = ["one", "two", "three", "four", "five", "six", "seven"];
  const { page, done } = await sessionsScreen(Object.fromEntries(ids.map(id => [id, { asks: ["continue", `post nothing, just tell me about ${id}`] }])));
  try {
    const suggestion = { rule: "cheaper_model", advice: "Across 7 sessions: use the cheaper one", figures: [], sessionIds: ids };
    await page.route(/\/api\/suggestions/, route => route.fulfill({ json: { recent: 20, sessions: ids, skipped: [], rules: [], suggestions: [suggestion] } }));
    await openSettingsPage(page, "Suggestions");
    const list = page.locator(".suggestion .session-links");
    await list.waitFor();
    const shown = list.locator(":scope > ul > li");
    expect(await shown.count()).toBe(5);
    expect(await shown.first().textContent()).toBe("continue · post nothing, just tell me about one");
    expect(await list.getByRole("link", { name: /about seven/ }).isVisible()).toBe(false);
    await list.getByText("2 more", { exact: true }).click();
    await list.getByRole("link", { name: /about seven/ }).waitFor();
  } finally { await done(); }
});

test("one rule's advice, and what it means, is said once over the sessions it was found in", async () => {
  const { page, done } = await sessionsScreen({ one: { asks: ["fix the menu"] }, two: { asks: ["fix the footer"] } });
  try {
    const found = (id: string, turns: string) => ({ rule: "repeated_cache_misses", advice: `${turns} turns read nothing, so they paid in full: look for what changes`, figures: [], sessionIds: [id] });
    await page.route(/\/api\/suggestions/, route => route.fulfill({ json: { recent: 20, sessions: ["one", "two"], skipped: [], rules: [], suggestions: [found("one", "2 of 2"), found("two", "3 of 4")] } }));
    await openSettingsPage(page, "Suggestions");
    await page.locator(".suggestion").waitFor();
    expect(await page.locator(".suggestion > p").allTextContents()).toEqual(["repeated cache misses in 2 sessions, so they paid in full: look for what changes"]);
    expect(await page.locator(".suggestion-sessions summary").allTextContents()).toEqual(["2 of 2 turns read nothing", "3 of 4 turns read nothing"]);
  } finally { await done(); }
});
