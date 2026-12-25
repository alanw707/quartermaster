import { openSettingsPage } from "./settings-navigation.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served, setPermissionLevel } from "./harness.ts";

/**
 * The page served by `qm serve`, driven in the installed Edge through
 * Playwright's library (no browser is downloaded). The core is the real
 * `qm serve`, from source or the executable under QM_CLI. Layout is not
 * asserted; what a user can read and click is.
 *
 * `bun run test:ui` runs only these tests.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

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

async function session(input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run(SONNET, input, { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

test("the page opened with the token lists a past session, and opens its exchange and cost table", async () => {
  fake.script({ chunks: ["Hello from the fake."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } });
  const id = await session("say hello\n");
  core = await serve(box);

  await page.goto(core.open);

  const row = page.locator(`#sessions tbody tr:has(td:nth-child(2) .record-title [data-session-link="${id}"])`);
  await row.waitFor();
  // The provider and unit every cost shares are said once, in the heading.
  expect(await row.textContent()).toContain("$0.0087");
  expect(await row.textContent()).not.toContain("(anthropic, USD)");
  expect(await page.locator("#sessions th", { hasText: "cost" }).textContent()).toBe("cost (anthropic, USD)");
  // The token does not stay in the address bar.
  expect(page.url()).not.toContain(core.token);

  await row.locator(`a[data-session-link="${id}"]`).click();
  await page.locator("#exchange").getByText("Hello from the fake.").waitFor();
  expect(await page.locator("#exchange").textContent()).toContain("say hello");
  const total = page.locator(".archive-total");
  expect(await total.textContent()).toContain("$0.008655 (anthropic, USD)");
}, 30_000);

test("sessions linked by a Handoff show where each came from, and a past session links to the one before and after it with the chain's total", async () => {
  fake.script(
    { chunks: ["Found it."], usage: { input: 1000, output: 100 } },
    { chunks: ["## Goal\nRename it."], usage: { input: 1000, output: 100 } },
    { chunks: ["Renamed."], usage: { input: 1000, output: 100 } },
    { chunks: ["## Goal\nCheck it."], usage: { input: 1000, output: 100 } },
  );
  const before = new Set(box.recordFiles());
  // The second session drafts a Handoff too, and quits: that one is not started.
  const result = await box.run([...SONNET, "--permissions", "allow-edits"], "find it\n/handoff\ns\n\n\n\n\n/handoff\nq\n", { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  const ids = box.recordFiles().filter((f) => !before.has(f)).map((f) => basename(f, ".jsonl"));
  const next = ids.find((id) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").includes('"started_from"'))!;
  const first = ids.find((id) => id !== next)!;
  core = await serve(box);

  await page.goto(core.open);
  const row = page.locator(`#sessions tbody tr:has(td:nth-child(2) .record-title [data-session-link="${next}"])`);
  await row.waitFor();
  expect(await row.locator(`[data-session-link="${first}"]`).count()).toBe(1);
  expect(await row.innerText()).not.toContain(first);
  expect(await row.textContent()).toContain("Handoff drafted, not started");
  // The first session is named in the second's "from" cell too, so its row is found by its own cell.
  const firstRow = page.locator(`#sessions tbody tr:has(td:nth-child(2) .record-title [data-session-link="${first}"])`);
  expect(await firstRow.textContent()).toContain("handed off");
  expect(await firstRow.textContent()).not.toContain("not started");

  await row.locator(`a[data-session-link="${next}"]`).click();
  const links = page.locator("#chain-links");
  await links.waitFor();
  expect(await links.textContent()).toContain("next: none");
  // Four turns of 1,000 input and 100 output at $3 and $15 per million: $0.018, one total.
  expect(await page.locator("#chain-totals").textContent()).toContain("total: $0.018000 (anthropic, USD) over 2 sessions");

  await links.locator(`a[data-session-link="${first}"]`).click();
  await page.locator(`h2[data-conversation="${first}"]`).waitFor();
  expect(await page.locator("#chain-links").locator(`a[data-session-link="${next}"]`).count()).toBe(1);
}, 30_000);

test("the inspector says why a request read less from cache than the one before it", async () => {
  fake.script({ chunks: ["One."], usage: { input: 100, output: 5, cacheRead: 900 } }, { chunks: ["Two."], usage: { input: 1100, output: 5, cacheRead: 0 } });
  const id = await session("alpha\nbeta\n");
  core = await serve(box);

  await page.goto(core.open);
  await page.locator("#sessions").locator(`a[data-session-link="${id}"]`).click();
  await page.locator(".archive-requests > summary").click();
  await page.locator("#requests tbody tr", { hasText: "2" }).last().getByRole("link").click();

  await page.locator("#parts tbody tr").first().waitFor();
  const line = await page.locator("#cache").textContent();
  expect(line).toContain("the cache broke here. Nothing in the prefix changed against request 1. The provider may have expired or evicted the cache, or the prefix may be too short to cache.");
  expect(await page.locator("#cache").getAttribute("class")).toBe("warning");
}, 30_000);

test("the inspector opens on a request from the session's request list, with its parts, a part in full, and the verified raw bytes", async () => {
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n" + "lots of output ".repeat(3200));
  fake.script(
    { chunks: ["Reading."], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } }, usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1100, output: 10, cacheRead: 900 } },
  );
  const id = await session("read the notes\n");
  core = await serve(box);

  await page.goto(core.open);
  await page.locator("#sessions").locator(`a[data-session-link="${id}"]`).click();
  await page.locator(".archive-requests > summary").click();
  const requested: string[] = [];
  page.on("request", r => requested.push(new URL(r.url()).pathname));
  const request = page.locator("#requests tbody tr", { hasText: "2" }).last();
  await request.getByRole("link").click();

  const parts = page.locator("#parts tbody tr:not(.part-breakdown)");
  await parts.first().waitFor();
  expect(await parts.count()).toBe(5);
  expect(await page.locator("#parts").textContent()).toContain("Tool result · Read notes.txt");
  expect(await page.locator("#parts").textContent()).toContain("Model reply → Read notes.txt");
  expect(await page.locator("#parts").textContent()).toContain("estimated");
  expect(await page.locator("#parts thead th").allTextContents()).toEqual(["#", "part", "≈ saved", "≈ sent", "share", "cache"]);
  expect(await parts.first().locator("td").count()).toBe(6);
  expect(await page.locator("#cache").textContent()).toContain("900");
  expect(await page.locator("#usage").textContent()).toContain("1,100");

  await page.locator(".context-savings summary").waitFor();
  const saved = await parts.filter({ hasText: "tool result" }).locator("td").nth(2).innerText();
  expect(Number(saved.replaceAll(",", ""))).toBeGreaterThan(0);
  expect(await page.locator(".context-savings summary").textContent()).toContain(saved + " tokens saved");
  await page.locator(".context-savings summary").click();
  await page.locator(".context-savings").getByText(/original → .* sent/).waitFor();
  expect(requested.some(p => p.endsWith("/requests/2/overview"))).toBe(true);
  expect(requested.some(p => p.endsWith("/requests/2/savings"))).toBe(true);
  expect(requested.some(p => /\/parts\/|\/raw$|\/tool-results$/.test(p))).toBe(false);
  await parts.filter({ hasText: "tool result" }).getByRole("link").click();
  await page.locator("#part").getByText("second line").waitFor();

  await page.getByRole("link", { name: "raw bytes" }).click();
  await page.locator("#verification").getByText("Verified: request 2 of 2").waitFor();
  expect(await page.locator("#raw").textContent()).toContain('"tool_result"');
});

test("Inspector labels instruction scopes and prompt and tool sources", async () => {
  await Bun.write(`${box.agents}/AGENTS.md`, "Be concise.");
  await Bun.write(`${box.work}/AGENTS.md`, "Use tabs.");
  await Bun.write(`${box.home}/prompts/tools/read.md`, "Read a file, as the user put it.\n");
  fake.script({ chunks: ["Hi."] });
  const id = await session("hello\n");
  core = await serve(box);
  await page.goto(core.open);
  await page.locator(`#sessions a[data-session-link="${id}"]`).click();
  await page.locator(".archive-requests > summary").click();
  await page.locator("#requests tbody tr").first().getByRole("link").click();
  const parts = page.locator("#parts tbody tr");
  await parts.getByText("Base instructions").first().waitFor();
  for (const [scope, dir] of Object.entries({ Global: box.agents, Project: box.work })) {
    const cell = parts.getByText(`AGENTS.md · ${scope}`);
    expect(await cell.getAttribute("title")).toBe(join(dir, "AGENTS.md"));
  }
  await parts.filter({ hasText: "system prompt" }).getByRole("link").click();
  await page.locator("#part").getByText("Use tabs.").waitFor();
  expect(await page.locator("#part pre").textContent()).toContain("You are an autonomous coding agent. Read files before editing;");
  expect(await page.locator("#part").textContent()).toContain("JSON characters");
  const sources = await page.locator("#sources").textContent();
  expect(sources).toContain("SYSTEM.md: builtin");
  expect(sources).toContain(`instructions: ${join(box.work, "AGENTS.md")}`);

  await parts.filter({ hasText: "tool definitions" }).getByRole("link").click();
  await page.locator("#part").getByText("Read a file, as the user put it.").waitFor();
  expect(await page.locator("#sources").textContent()).toContain(`tools/read.md: ${join(box.home, "prompts", "tools", "read.md")}`);
});

test("the inspector shows a part the cache ended inside as partly cached, with its estimated cached tokens", async () => {
  const long = "the long message ".repeat(6000).trim();
  fake.script(
    { chunks: ["One."], usage: { input: 100, output: 5, cacheWrite: 9900 } },
    { chunks: ["Two."], usage: { input: 5000, output: 5, cacheRead: 5000 } },
  );
  const id = await session(`${long}\nbeta\n`);
  core = await serve(box);
  const inspected = await core.json(`/api/sessions/${id}/requests/2`);
  const message = inspected.parts[2];

  await page.goto(core.open);
  await page.locator("#sessions").locator(`a[data-session-link="${id}"]`).click();
  await page.locator(".archive-requests > summary").click();
  await page.locator("#requests tbody tr", { hasText: "2" }).last().getByRole("link").click();

  const row = page.locator("#parts tbody tr:not(.part-breakdown)").nth(2);
  await row.waitFor();
  const cached = message.cachedTokens.toLocaleString("en-US");
  expect(await row.textContent()).toContain(`partly, ≈ ${cached}`);
  expect(await page.locator("#cache").textContent()).toContain(`ends inside part 2 (user message), about ${cached} of its`);
});

test("the session view ranks its tool results by cost, opens a tool to list its calls, and marks usage the provider did not report", async () => {
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
  fake.script(
    { chunks: ["Reading."], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } }, usage: { input: 1000, output: 20, cacheRead: 300, cacheWrite: 40 } },
    { chunks: ["Read it."], usage: null },
  );
  const id = await session("read the notes\n");
  core = await serve(box);

  await page.goto(core.open);
  await page.locator("#sessions").locator(`a[data-session-link="${id}"]`).click();
  await page.locator(".archive-requests > summary").click();
  // Uncached input, cache reads and cache writes apart, as reported; nothing reported is said so in every token cell.
  const first = page.locator("#requests tbody tr").first();
  await first.waitFor();
  expect((await first.locator("td").allTextContents()).slice(2, 7)).toEqual(["1.3k", "1k", "300", "40", "20"]);
  const second = page.locator("#requests tbody tr").nth(1);
  expect((await second.locator("td").allTextContents()).slice(2, 7)).toEqual(Array(5).fill("not reported"));

  // The figures the core worked out (tool-result-costs.test.ts checks them against the wire), as the table draws them.
  const costs = await core.json(`/api/sessions/${id}/tool-results`);
  const { characters, estimatedTokens } = costs.tools[0].calls[0];
  expect(await page.locator("#tool-results").count()).toBe(0);
  await page.locator(".tool-report > summary").click();
  const table = page.locator("#tool-results");
  await table.waitFor();
  expect(await table.locator("thead th").count()).toBe(5);
  const tool = table.locator("tbody tr").first();
  expect(await tool.locator("td").allTextContents()).toEqual(["read", "1", String(characters), "1", `≈ ${estimatedTokens}`]);
  await tool.getByRole("link", { name: "read" }).click();
  const call = table.locator("tbody tr.call");
  await call.waitFor();
  expect(await call.locator("td").allTextContents()).toEqual(["notes.txt", "", String(characters), "1", `≈ ${estimatedTokens}`]);
}, 30_000);

test("a long session's requests are paged, the latest page first, and a page holding a failed request is marked and a click away", async () => {
  await Bun.write(`${box.work}/notes.txt`, "first line\n");
  const read = (n: number) => ({ chunks: [`Read ${n}.`], toolUse: { id: `toolu_${n}`, name: "read", input: { path: "notes.txt" } } });
  // Request 1 reads, request 2 fails and is retried as request 3, then 49 more reads and an answer: 52 requests.
  fake.script(read(0), { chunks: [], status: 529, errorType: "overloaded_error", errorMessage: "Overloaded", retryAfter: "0" }, ...Array.from({ length: 49 }, (_, i) => read(i + 1)), { chunks: ["Done."] });
  const id = await session("read it many times\n");
  core = await serve(box);

  await page.goto(core.open);
  await page.locator("#sessions").locator(`a[data-session-link="${id}"]`).click();
  await page.locator(".archive-requests > summary").click();
  const pager = page.locator("#requests-pager");
  await pager.waitFor();
  expect(await pager.textContent()).toContain("Requests 51–52 of 52");
  expect(await page.locator("#requests tbody tr").count()).toBe(2);
  expect(await page.locator("#requests .turn-facts").textContent()).toContain("52 requests (2 on this page)");

  await pager.getByRole("link", { name: "⚠ 1" }).click();
  await pager.getByText("Requests 1–50 of 52").waitFor();
  expect(await page.locator("#requests tbody tr").count()).toBe(50);
  expect(await page.locator("#requests tr.failed").count()).toBe(1);
  expect(await page.locator("#requests tr.failed td").nth(2).textContent()).toBe("not reported");
}, 60_000);

test("a session started from the form streams its reply and shows the turn's usage, and shows as running in the list", async () => {
  fake.script({ chunks: ["Hello ", "from ", "the app."], usage: { input: 1000, output: 200 } });
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  setPermissionLevel(box, "allow-edits");
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Provider").selectOption("anthropic");
  await page.getByLabel("Model").locator("option[value='claude-sonnet-4-5']").waitFor({ state: "attached" });
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByRole("button", { name: /^Start$/ }).click();

  await page.getByLabel("Message").fill("say hello");
  await page.getByRole("button", { name: "Send" }).click();

  const live = page.locator("#live");
  await live.getByText("Hello from the app.").waitFor();
  // Attached: a finished turn folds its usage line under "Worked for" (ADR-0017).
  await live.getByText("turn 1 cost: $0.006000 (anthropic, USD)").waitFor({ state: "attached" });
  expect(await live.textContent()).toContain("say hello");
  expect(await live.textContent()).toContain("context: 1,200 of 200,000 tokens (0.6%)");

  // Back to the list: the session is there, idle between turns, as the sidebar says; and it opens live again.
  await page.getByRole("link", { name: "Quartermaster" }).click();
  const id = basename(box.recordFiles()[0]!, ".jsonl");
  const row = page.locator(`#sessions tbody tr:has(td:nth-child(2) .record-title [data-session-link="${id}"])`);
  await row.waitFor();
  expect(await row.textContent()).toContain("idle");
  await row.locator(`a[data-session-link="${id}"]`).click();
  await page.locator("#live").getByText("Hello from the app.").waitFor();

  // End session asks in place first (critique live#7): No keeps the session, and nothing was ended.
  await page.getByRole("button", { name: "Session menu" }).click();
  await page.getByRole("button", { name: "End session" }).click();
  const ask = page.getByRole("group", { name: "End session?" });
  await ask.getByRole("button", { name: "No" }).click();
  await ask.waitFor({ state: "detached" });
  expect(await page.locator("#live").getByText("Session ended by you", { exact: true }).count()).toBe(0);
  await page.getByRole("button", { name: "End session" }).click();
  await ask.getByRole("button", { name: "Yes" }).click();
  // Attached: the live session-end line folds into the finished turn (ADR-0017).
  await page.locator("#live").getByText("Session ended by you").waitFor();
  // The session menu says so too: it was written while the session ran.
  expect(await page.locator(".facts").textContent()).toEndWith(" · ended by you");
}, 30_000);

test("a write asked about in a session from the app is allowed from the page, and its result shown", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "from-page.txt", content: "allowed\n" } } },
    { chunks: ["File written."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  setPermissionLevel(box, "ask");
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Provider").selectOption("anthropic");
  await page.getByLabel("Model").locator("option[value='claude-sonnet-4-5']").waitFor({ state: "attached" });
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByRole("button", { name: /^Start$/ }).click();
  // No turn running: no Interrupt (live#6), rather than a faded one.
  await page.getByLabel("Message").waitFor();
  expect(await page.getByRole("button", { name: "Interrupt" }).count()).toBe(0);

  await page.getByLabel("Message").fill("write the file");
  await page.getByRole("button", { name: "Send" }).click();
  const live = page.locator("#live");
  await live.getByText("Permission needed to write from-page.txt (8 characters):").waitFor();
  expect(await page.getByRole("button", { name: "Interrupt" }).isEnabled()).toBe(true);
  await page.getByRole("button", { name: "Allow", exact: true }).click();

  await live.getByText("File written.").waitFor();
  // Milestone six: the work is folded under "Worked for", and a card shows its result once opened (Ctrl+O).
  await live.locator("details.worked > summary").click();
  await page.keyboard.press("Control+o");
  expect(await live.locator(".result").textContent()).toContain("Created from-page.txt (8 characters).");
  expect(await live.textContent()).toContain("write: allowed (by you)");
  expect(await page.getByRole("button", { name: "Allow", exact: true }).count()).toBe(0);
  await page.getByRole("button", { name: "Interrupt" }).waitFor({ state: "detached" });
  expect(readFileSync(join(box.work, "from-page.txt"), "utf8")).toBe("allowed\n");
}, 30_000);

test("a past session repriced against a model picked from another provider's table", async () => {
  fake.script({ chunks: ["Hello from the fake."], usage: { input: 1000, output: 200, cacheRead: 5100, cacheWrite: 300 } });
  const id = await session("say hello\n");
  core = await serve(box);
  await page.goto(core.open);
  await page.locator(`#sessions tbody tr:has(td:nth-child(2) .record-title [data-session-link="${id}"])`).locator(`a[data-session-link="${id}"]`).click();

  await page.getByRole("link", { name: "Reprice" }).click();
  await page.getByLabel("Model").selectOption({ label: "copilot / claude-haiku-4.5" });
  await page.getByRole("button", { name: "Reprice" }).click();

  const total = page.locator("#repricing tbody tr", { hasText: "total" });
  await total.waitFor();
  // 1000*100 + 200*500 + 5100*10 + 300*125 credits per million, beside the session's own cost.
  expect(await total.textContent()).toContain("0.288500 (copilot, credits) = $0.002885 (copilot, USD)");
  expect(await total.textContent()).toContain("$0.008655 (anthropic, USD)");
  expect(await page.getByRole("note").first().textContent()).toContain("cannot tell whether claude-haiku-4.5 would have done the work as well");

  // An unpriced model is not offered.
  expect(await page.getByLabel("Model").locator("option", { hasText: "gpt-5.3-codex-spark" }).count()).toBe(0);
}, 30_000);

test("a past session's context usage report: per-turn table and bars by category, and the largest parts, all labelled estimated", async () => {
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
  fake.script(
    { chunks: ["Reading."], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } }, usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1100, output: 10, cacheRead: 900 } },
  );
  const id = await session("read the notes\n");
  core = await serve(box);
  await page.goto(core.open);
  await page.locator(`#sessions tbody tr:has(td:nth-child(2) .record-title [data-session-link="${id}"])`).locator(`a[data-session-link="${id}"]`).click();

  // Usage by turn opens the drawer's Usage tab.
  await page.getByRole("button", { name: "Usage by turn" }).click();
  await page.locator(".drawer-tabs").locator("#analysis-view:has(option[value=usage]:checked)").waitFor();

  const turn = page.locator("#drawer #context-turns tbody tr").first();
  const profile = page.locator(".output-details");
  expect(await profile.getAttribute("open")).toBeNull();
  await profile.locator("summary").press("Enter");
  await profile.getByText("1 tool call", { exact: false }).waitFor();
  expect(await profile.textContent()).toContain("30 reported output tokens");
  expect(await profile.textContent()).toContain("16 characters");
  expect(await profile.textContent()).not.toContain("notes.txt");
  expect(await page.locator(".usage-turns").getAttribute("open")).toBeNull();
  await page.locator(".usage-turns > summary").click();
  await turn.waitFor();
  // 1,100 input + 900 cached-read, against claude-sonnet-4-5's 200,000; the exact figure on hover.
  expect(await turn.textContent()).toContain("2k · 1.0%");
  expect(await turn.locator(".context").getAttribute("title")).toContain("2,000 tokens sent by request 2");
  expect(await turn.textContent()).toContain("read the notes");
  expect(await page.locator(".legend").textContent()).toContain("Tool results");
  expect(await page.locator(".legend").textContent()).toContain("Base instructions");
  expect(await page.locator(".legend").textContent()).not.toContain("System prompt (unattributed)");
  // The latest context large, and one bar per turn.
  expect(await page.locator("#context-now .context-bar.big").count()).toBe(1);
  expect(await page.locator("#context-now").textContent()).toContain("Context now: 2k of 200k (1.0%)");
  expect(await page.locator("#context-turns .context-bar").count()).toBe(1);
  expect(await page.locator("#largest-parts tbody tr").count()).toBe(5);
  expect(await page.locator("#largest-parts").textContent()).toContain("first line");
  expect(await page.locator("#drawer .key").first().textContent()).toContain("estimated");
}, 30_000);

test("suggestions are shown with their figures and a link to the session they came from; with nothing to suggest, the view says so", async () => {
  // Sonnet at $0.33 for these tokens; claude-3-haiku-20240307 at $0.0275.
  fake.script({ chunks: ["Done."], usage: { input: 100000, output: 2000 } });
  const id = await session("do it\n");
  core = await serve(box);
  await page.goto(core.open);

  await openSettingsPage(page, "Suggestions");

  const suggestion = page.locator(".suggestion").first();
  await suggestion.waitFor();
  expect(await suggestion.textContent()).toContain("hand off to claude-3-haiku-20240307");
  expect(await suggestion.locator(".figures").textContent()).toContain("$0.027500 (anthropic, USD)");
  expect(await suggestion.getByRole("note").textContent()).toContain("cannot tell whether");
  await suggestion.locator(`a[data-session-link="${id}"]`).click();
  await page.locator("#exchange").waitFor();

  // A later session on the cheapest model trips nothing: over the one most recent session, nothing to suggest.
  fake.script({ chunks: ["Done."], usage: { input: 1000, output: 200 } });
  const cheap = ["run", "--provider", "anthropic", "--model", "claude-3-haiku-20240307"];
  expect((await box.run(cheap, "do it\n", { QM_ANTHROPIC_BASE_URL: fake.url })).code).toBe(0);
  await openSettingsPage(page, "Suggestions");
  await page.getByLabel("Recent sessions").fill("1");
  await page.getByLabel("Recent sessions").press("Enter");
  await page.getByText("Nothing to suggest").waitFor();
  expect(await page.locator(".suggestion").count()).toBe(0);
  // It says what was checked.
  expect(await page.locator(".rules-checked li").count()).toBe(4);
  expect(await page.locator('.rules-checked li[data-rule="tool_results_fill_context"]').textContent()).toBe("tool results over 50% of the last turn's context");
}, 30_000);

test("the page without the token shows no sessions and says why", async () => {
  fake.script({ chunks: ["Hi."], usage: { input: 10, output: 2 } });
  const id = await session("hi\n");
  core = await serve(box);

  await page.goto(core.address + "/");

  await page.getByRole("alert").waitFor();
  expect(await page.getByRole("alert").textContent()).toContain("token");
  expect(await page.content()).not.toContain(id);
}, 30_000);

const HANDOFF = [
  "## Goal\nRename the widget.",
  "## Done so far\nFound the widget in src/widget.ts.",
  "## Decisions made\nNone.",
  "## Files involved\nsrc/widget.ts",
  "## Next steps\nRename it.",
  "## Open questions\nNone.",
].join("\n\n");

/** Start a session from the new-session form and send it one message. */
async function liveSession(message: string, reply: string): Promise<void> {
  setPermissionLevel(box, "allow-edits");
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Provider").selectOption("anthropic");
  await page.getByLabel("Model").locator("option[value='claude-sonnet-4-5']").waitFor({ state: "attached" });
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByRole("button", { name: /^Start$/ }).click();
  await page.getByLabel("Message").fill(message);
  await page.getByRole("button", { name: "Send" }).click();
  await page.locator("#live").getByText(reply).waitFor();
}

test("a Handoff drafted from the app is edited, started on another model, and the new session's first reply shown", async () => {
  fake.script(
    { chunks: ["Found it in src/widget.ts."], usage: { input: 1000, output: 100 } },
    { chunks: [HANDOFF], usage: { input: 1200, output: 300 } },
    { chunks: ["Renaming it to gadget."], usage: { input: 900, output: 50 } },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  await liveSession("find the widget", "Found it in src/widget.ts.");
  const first = basename(box.recordFiles()[0]!, ".jsonl");
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Private draft for the original model.");

  await page.getByRole("button", { name: "Session menu" }).click();
  await page.getByRole("button", { name: "Hand off" }).click();
  const live = page.locator("#live");
  await live.getByText("Handoff requested by Quartermaster").waitFor();
  const text = page.getByLabel("Handoff text");
  await text.waitFor();
  expect(await text.inputValue()).toBe(HANDOFF);
  // Attached: the live session-end line folds into the finished turn (ADR-0017).
  await live.getByText("Session ended with a Handoff").waitFor();
  expect(await page.locator(".facts").first().textContent()).toEndWith(" · ended with a Handoff");
  // The defaults are the old session's; another model is offered with its context limit.
  expect(await page.getByLabel("Model").inputValue()).toBe("claude-sonnet-4-5");
  expect(await page.getByLabel("Project folder", { exact: true }).inputValue()).toBe(box.work);
  expect(await page.locator("#start-permissions").textContent()).toStartWith("Edits go ahead; commands ask first");
  expect(await page.getByLabel("Model").locator("option[value='claude-haiku-4-5']").textContent()).toBe("claude-haiku-4-5 (200,000 tokens)");

  const edited = HANDOFF.replace("Rename it.", "Rename it to gadget.");
  await text.fill(edited);
  await page.getByLabel("Model").selectOption("claude-haiku-4-5");
  await page.getByRole("button", { name: "Start new session" }).click();

  await page.locator("#live").getByText("Renaming it to gadget.").waitFor();
  const second = box.recordFiles().map((f) => basename(f, ".jsonl")).find((id) => id !== first)!;
  expect(await page.locator(`h2[data-conversation="${second}"]`).count()).toBe(1);
  expect(await page.locator(".facts").textContent()).toContain("claude-haiku-4-5");
  // Its first message was the edited Handoff, on the model chosen.
  expect(fake.requests[2]!.json.model).toBe("claude-haiku-4-5");
  expect(JSON.stringify(fake.requests[2]!.json.messages)).toContain("Rename it to gadget.");
  expect(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue()).toBe("");
  await page.locator(`#tabs [data-session="${first}"] [aria-pressed]`).click();
  await page.locator("#handoff-started").locator(`a[data-session-link="${second}"]`).waitFor();
  expect(await page.getByRole("textbox", { name: "Unsent draft", exact: true }).inputValue()).toBe("Private draft for the original model.");
  expect(await page.getByRole("button", { name: "Start new session" }).count()).toBe(0);
  expect(JSON.stringify(fake.requests.map(r => r.json))).not.toContain("Private draft");
}, 30_000);

test("a drafting failure in the app offers retry and the rules; the rule-built Handoff is marked so", async () => {
  fake.script(
    { chunks: ["Found it in src/widget.ts."] },
    { chunks: [], status: 400, errorType: "invalid_request_error", errorMessage: "fake: malformed request" },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" });
  await page.goto(core.open);
  await liveSession("find the widget", "Found it in src/widget.ts.");

  await page.getByRole("button", { name: "Session menu" }).click();
  await page.getByRole("button", { name: "Hand off" }).click();
  await page.getByText("fake: malformed request").first().waitFor();
  expect(await page.getByRole("button", { name: "Retry drafting" }).count()).toBe(1);
  await page.getByRole("button", { name: "Build by fixed rules" }).click();

  await page.getByText("Handoff (rule-built)").waitFor();
  expect(await page.getByLabel("Handoff text").inputValue()).toContain("## Goal\nfind the widget");
}, 30_000);

test("a past session whose Handoff was never started shows it, and starts it from its view", async () => {
  fake.script(
    { chunks: ["Found it in src/widget.ts."], usage: { input: 1000, output: 100 } },
    { chunks: [HANDOFF], usage: { input: 1200, output: 300 } },
    { chunks: ["Picking it up."], usage: { input: 900, output: 50 } },
  );
  const id = await session("find the widget\n/handoff\nq\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  await page.locator(`#sessions tbody tr:has(td:nth-child(2) .record-title [data-session-link="${id}"])`).locator(`a[data-session-link="${id}"]`).click();
  const text = page.getByLabel("Handoff text");
  await text.waitFor();
  expect(await text.inputValue()).toBe(HANDOFF);
  // The drafting message in the exchange is Quartermaster's, not the developer's.
  expect(await page.locator("#exchange").textContent()).toContain("Handoff requested by Quartermaster");
  await page.getByRole("button", { name: "Start new session" }).click();
  await page.locator("#live").getByText("Picking it up.").waitFor();

  // Back on the old session: started, and the start is not offered again.
  await page.getByRole("link", { name: "Quartermaster" }).click();
  // Both the old session's row and the new one's "from" link open the old session.
  await page.locator("#sessions").locator(`a[data-session-link="${id}"]`).first().click();
  await page.getByText("Continued in").waitFor();
  expect(await page.getByRole("button", { name: "Start new session" }).count()).toBe(0);
}, 30_000);

test("archive shows progress, then messages even if optional history stalls or fails", async () => {
  fake.script({ chunks: ["Saved answer."] });
  const id = await session("Saved question\n");
  core = await serve(box);
  const base = "**/api/sessions/" + id;
  let release!: () => void, finish!: () => void;
  const body = new Promise<void>(resolve => { release = resolve; });
  const chain = new Promise<void>(resolve => { finish = resolve; });
  await page.route(base, async route => { await body; await route.continue(); });
  await page.route(base + "/chain", async route => { await chain; await route.fulfill({ status: 500, json: {error:"unavailable"} }); }, { times: 1 });
  await page.goto(core.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.getByText("Opening conversation…").waitFor({ timeout: 4000 });
  release();
  const answer = page.locator("#exchange").getByText("Saved answer.");
  await answer.waitFor({ timeout: 5000 });
  finish();
  await page.getByRole("button", {name:"Try again"}).click({timeout: 5000});
  await page.locator(".archive-total").waitFor();
  expect(await answer.isVisible()).toBe(true);
}, 25000);
