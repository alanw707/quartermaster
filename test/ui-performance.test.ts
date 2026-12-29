import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { desktopWindow } from "../scripts/bench-webview.ts";
import { startFakeProvider, type FakeProvider, type Script } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Milestone six's performance budget (spec section 8). A live session whose
 * Exchange has 2,000 entries (200 turns, each a message, thinking, 6 tool
 * calls with their results, a reply and its usage):
 * - opens to its last turn painted in under 1 s;
 * - scrolls from top to bottom with no frame over 50 ms;
 * - paints a keypress in the composer within 50 ms while a reply streams 100 deltas a second.
 * On CI the thresholds are doubled: its machines are slower, and the local figures are the ones that count.
 *
 * Set QM_PERF_DESKTOP=1 and QM_CLI to the installed qm.exe to run the same
 * cases in its WebView2 window. This keeps the native window size and the
 * local limits. The default uses a separate browser at a fixed viewport.
 *
 * The record is written by a fixture writer before anything is measured: one real turn is
 * made through the fake provider, then its exchange events (not its requests, which the page
 * never reads) are written 200 times into an ended session's record, which is then continued,
 * so it opens in the live view; the typing test uses the template's session.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
// Opt into the 10,000-entry stress case locally with QM_PERF_LONG=1.
const TURNS = process.env.QM_PERF_LONG === "1" ? 1000 : 200;
const desktop = process.env.QM_PERF_DESKTOP === "1";
const SCALE = process.env.CI && !desktop ? 2 : 1;
const OPEN_MS = 1000 * SCALE;
const FRAME_MS = 50 * SCALE;
const KEY_MS = 50 * SCALE;

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | Awaited<ReturnType<typeof desktopWindow>>;
let id: string;
/** The 200-turn record's session. */
let big: string;

const post = (path: string, body: unknown = {}) =>
  core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function sessionView(sessionId: string) {
  const response = await core.api(`/api/sessions/${sessionId}`);
  if (response.status !== 200) throw new Error(`Session view returned ${response.status}`);
  return await response.json() as { session: { live?: { busy: boolean } }; exchange: unknown[] };
}

async function idle(): Promise<void> {
  for (let i = 0; i < 400; i++) {
    const s = (await sessionView(id)).session;
    if (s.live && !s.live.busy) return;
    await Bun.sleep(10);
  }
  throw new Error("the turn did not end");
}

/**
 * An ended session of `TURNS` turns, each the template turn's exchange events with its
 * message and tool call ids made its own. Returns its id.
 */
function writeBigRecord(): string {
  const file = box.recordFiles().find((path) => path.includes(id))!;
  const events = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const start = events.find((event) => event.type === "session_start");
  const from = events.findIndex((event) => event.type === "user_message");
  const to = events.findIndex((event) => event.type === "turn_usage");
  const turn = events.slice(from, to + 1).filter((event) => event.type !== "block" && event.type !== "request");
  const bigId = `${id.slice(0, 16)}perf00`;
  const out: unknown[] = [{ ...start, sessionId: bigId }];
  for (let n = 0; n < TURNS; n++) {
    const text = JSON.stringify(turn).replaceAll("toolu_0_", `toolu_${n}_`).replaceAll("Step 0:", `Step ${n}:`).replaceAll("Turn 0 is done", `Turn ${n} is done`).replaceAll('"turn":1,', `"turn":${n + 1},`);
    out.push(...JSON.parse(text));
  }
  out.push({ type: "session_end", time: new Date().toISOString(), reason: "user_exit" });
  const lines = out.map((event, seq) => JSON.stringify({ ...(event as object), seq }));
  writeFileSync(join(box.home, "sessions", `${bigId}.jsonl`), lines.join("\n") + "\n");
  return bigId;
}

/** One turn's responses: thinking and a read, five more tool calls, then the reply. */
function turnScript(n: number): Script[] {
  const tools: Script[] = [
    { chunks: [], thinking: [`Planning step ${n}`], toolUse: { id: `toolu_${n}_0`, name: "read", input: { path: "a.txt" } } },
    { chunks: [], toolUse: { id: `toolu_${n}_1`, name: "grep", input: { pattern: "alpha" } } },
    { chunks: [], toolUse: { id: `toolu_${n}_2`, name: "ls", input: { path: "." } } },
    { chunks: [], toolUse: { id: `toolu_${n}_3`, name: "write", input: { path: `out${n % 5}.txt`, content: `turn ${n}\nline two\n` } } },
    { chunks: [], toolUse: { id: `toolu_${n}_4`, name: "edit", input: { path: `out${n % 5}.txt`, oldText: "line two", newText: "line 2" } } },
    { chunks: [], toolUse: { id: `toolu_${n}_5`, name: "shell", input: { command: "Write-Output done" } } },
  ];
  return [...tools, { chunks: [`Turn ${n} is done. `, "Here is a short summary of what changed and why, so the reply has some length to it."] }];
}

beforeAll(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  await Bun.write(`${box.work}/a.txt`, "alpha\nbeta\n");
  core = desktop
    ? await desktopWindow(box, fake.url, false, { QM_NO_BROWSER: "1" })
    : await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  id = ((await response.json()) as { id: string }).id;
  await idle();
  fake.script(...turnScript(0));
  expect((await post(`/api/sessions/${id}/messages`, { text: "Step 0: carry on with the next part." })).status).toBe(202);
  await idle();
  big = writeBigRecord();
  // Continued, it runs again, and opens in the live view as any running session does.
  const continued = await post(`/api/sessions/${big}/continue`);
  expect(continued.status).toBeLessThan(300);
  if ("page" in core) {
    page = core.page;
    console.log("WebView2", core.edge, await page.evaluate("[innerWidth, innerHeight, devicePixelRatio]"), core.graphics);
  } else {
    browser = await chromium.launch({ channel: "msedge" });
    page = await browser.newPage();
    await page.setViewportSize({ width: 1400, height: 900 });
  }
}, 600_000);

afterAll(async () => {
  fake.release();
  await browser?.close();
  await core?.stop();
  await fake?.stop();
  box?.cleanup();
});

test(`a session of ${TURNS * 10} entries opens to its last turn in under a second`, async () => {
  const exchange = (await sessionView(big)).exchange;
  expect(exchange.length).toBeGreaterThanOrEqual(TURNS * 10);
  if ("open" in core) await page.goto(core.open);
  const link = page.locator(`#sidebar [data-session="${big}"]`).getByRole("link");
  await link.waitFor();
  // Count input queueing and rendering, not Playwright waiting for the link to become actionable.
  await page.evaluate(`document.addEventListener("pointerdown", event => { window.qmOpenedAt = event.timeStamp; }, { capture: true, once: true })`);
  await link.click();
  // The last turn painted: its message in the page, then the next frame.
  await page.locator(".exchange-content > .turn:last-of-type .item.user", { hasText: `Step ${TURNS - 1}:` }).waitFor();
  const took = (await page.evaluate("new Promise((done) => requestAnimationFrame(() => done(performance.now() - window.qmOpenedAt)))")) as number;
  console.log(`opened in ${Math.round(took)} ms`);
  expect(took).toBeLessThan(OPEN_MS);
}, 60_000);

test("scrolling from top to bottom has no frame over 50 ms", async () => {
  await page.locator("#live").evaluate((live: any) => { live.dispatchEvent(new (globalThis as any).WheelEvent("wheel", { bubbles: true, deltaY: -live.scrollTop })); live.scrollTop = 0; });
  // A screen (less a little) a frame, top to bottom; the longest gap between frames is the worst one.
  const worst = (await page.evaluate(`new Promise((done) => {
    const live = document.getElementById("live");
    const step = live.clientHeight * 0.8;
    let last = 0;
    let worst = 0;
    const frame = (now) => {
      worst = Math.max(worst, now - last);
      last = now;
      if (live.scrollTop + live.clientHeight >= live.scrollHeight - 1) return done(worst);
      live.scrollTop += step;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame((now) => {
      last = now;
      live.scrollTop += step;
      requestAnimationFrame(frame);
    });
  })`)) as number;
  console.log(`worst frame while scrolling: ${Math.round(worst)} ms`);
  if (TURNS === 1000) {
    // Keep the late verification update in the scenario even on a slow machine.
    await page.locator("#live .turn p.not-verified").nth(TURNS - 1).waitFor({ timeout: 10000 });
  }
  expect(worst).toBeLessThan(FRAME_MS);
}, 60_000);

test("older turns mount work on demand and retain the open diff when folded again", async () => {
  const turns = page.locator("#live .turn");
  expect(await turns.count()).toBe(TURNS);
  const first = turns.first();
  await first.getByText("Step 0: carry on with the next part.").waitFor();
  expect(await first.locator(".worked-items").count()).toBe(0);
  expect(await turns.locator(".worked-items").count()).toBe(2);
  const summary = first.locator("details.worked > summary");
  await summary.press("Enter");
  const edit = first.locator('.card[data-tool="edit"]');
  await edit.locator("details > summary").first().press("Enter");
  const diff = edit.locator("table.diff");
  await diff.waitFor();
  expect(await diff.textContent()).toContain("line 2");
  await summary.press("Space");
  await diff.waitFor({ state: "hidden" });
  await summary.press("Enter");
  await diff.waitFor();
  expect(await first.locator(".worked-items").count()).toBe(1);
  expect(await turns.locator(".worked-items").count()).toBe(3);
  await summary.press("Space");
}, 30_000);

test("a quick expansion of a just-mounted card survives its first paint and follows the next Ctrl+O", async () => {
  // Activate the nested control at its first opportunity, before a passive effect
  // could overwrite the reader's input with the initial collapsed state.
  const observed = await page.evaluate(`(async () => {
    const turns = [...document.querySelectorAll("#live .turn")].slice(1, 9);
    const controls = turns.map(turn => turn.querySelector("details.worked"));
    await Promise.all(controls.map(details => new Promise(resolve => {
      const observer = new MutationObserver(() => {
        const summary = details.querySelector('.card[data-tool="edit"] > details > summary');
        if (!summary) return;
        observer.disconnect();
        summary.click();
        resolve();
      });
      observer.observe(details, { childList: true, subtree: true });
      details.querySelector("summary").click();
    })));
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
    return controls.map(d => Boolean(d.querySelector('.card[data-tool="edit"] > details[open] table.diff')));
  })()`);
  expect(observed).toEqual(Array(8).fill(true));
  await page.keyboard.press("Control+o");
  const edit = page.locator("#live .turn").nth(1).locator('.card[data-tool="edit"]');
  await edit.locator("table.diff").waitFor({ state: "attached" });
  await page.keyboard.press("Control+o");
  await edit.locator("table.diff").waitFor({ state: "detached" });
}, 30_000);

test("a keypress in the composer paints within 50 ms while a reply streams 100 deltas a second", async () => {
  const deltas = Array.from({ length: 400 }, (_, i) => `word${i} `);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  fake.script({ chunks: deltas, chunkDelayMs: 10 });
  const composer = page.getByLabel("Message");
  await composer.click();
  await composer.fill("");
  expect((await post(`/api/sessions/${id}/messages`, { text: "stream a long reply" })).status).toBe(202);
  await page.locator("#live").getByText(/word50 /).waitFor();
  // From each key's event to the frame that shows it.
  await page.evaluate(`window.qmKeys = []; document.addEventListener("keydown", (event) => {
    const at = event.timeStamp;
    requestAnimationFrame(() => requestAnimationFrame((now) => window.qmKeys.push(now - at)));
  }, { capture: true })`);
  for (const key of "steadytyping") {
    await page.keyboard.press(key);
    await Bun.sleep(60);
  }
  const lags = (await page.evaluate("window.qmKeys")) as number[];
  const worst = Math.max(...lags);
  console.log(`worst keypress to paint: ${Math.round(worst)} ms over ${lags.length} keys`);
  expect(lags.length).toBe(12);
  expect(worst).toBeLessThan(KEY_MS);
  expect(await composer.inputValue()).toBe("steadytyping");
  await page.locator("#live").getByText(/word399/).waitFor();
}, 60_000);

test("a burst of split Markdown in the large session settles exactly without losing a draft", async () => {
  await page.locator(`#sidebar [data-session="${big}"]`).getByRole("link").click();
  const code = Array.from({ length: 300 }, (_, i) => "export const value" + i + " = " + i + ";\n");
  const chunks = ["Streaming a table.\n\n", "~~", "~ts\n", ...code, "~~~\n\n", "| State |\n", "| --- |\n", "| Settled |\n"];
  fake.script({ chunks, chunkDelayMs: 8 });
  const input = page.getByLabel("Message");
  await input.fill("Please stream code");
  await input.press("Enter");
  const latest = page.locator("#live .turn").last();
  await latest.getByText("Streaming a table.").waitFor();
  await input.fill("Keep my draft");
  await latest.getByRole("cell", { name: "Settled" }).waitFor();
  await page.getByRole("button", { name: "Send", exact: true }).waitFor();
  expect(await latest.locator("pre code").textContent()).toBe(code.join(""));
  expect(await input.inputValue()).toBe("Keep my draft");
}, 60000);

test(`reading back, typing and interrupting during a long reply in the ${TURNS * 10}-entry session`, async () => {
  await page.locator(`#sidebar [data-session="${big}"]`).getByRole("link").click();
  if (TURNS === 1000) await page.locator("#live .turn p.not-verified").nth(TURNS - 1).waitFor({ timeout: 10000 });
  const before = fake.requests.length;
  const lines = Array.from({ length: 900 }, (_, i) => `const line${i} = "a long line of code";\n`);
  let sent = 0;
  fake.script({ chunks: ["~~~ts\n", ...lines, "~~~\n\nNever shown."], holdLast: true, chunkDelayMs: 8, onChunkSent: () => sent++ });
  const input = page.getByLabel("Message", { exact: true });
  await input.fill("Read and stop");
  await input.press("Enter");
  const turn = page.locator("#live .turn").last();
  await turn.locator("pre code", { hasText: "line60 " }).waitFor();
  const at = await page.evaluate(`(() => {
    const live = document.getElementById("live");
    if (live.scrollTop < 2 * live.clientHeight) throw Error("No history to read back");
    live.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -2 * live.clientHeight }));
    live.scrollTop -= 2 * live.clientHeight;
    const start = live.scrollTop;
    window.qmLag = [];
    const down = event => {
      if (event.target.tagName === "TEXTAREA") requestAnimationFrame(() => requestAnimationFrame(() => window.qmLag.push(performance.now() - event.timeStamp)));
    };
    document.addEventListener("keydown", down, true);
    const stop = document.querySelector("button.stop-turn");
    // Capture before the UI's click handler. By the time a second bubble
    // listener runs, Stop can already be disabled and showing "Stopping…".
    stop.addEventListener("click", e => {
      document.removeEventListener("keydown", down, true);
      const observer = new MutationObserver(() => {
        const elapsed = performance.now() - e.timeStamp;
        if (stop.disabled || !stop.isConnected) window.qmStopMs ??= elapsed;
        if (!stop.isConnected) {
          window.qmStopRemovedMs = elapsed;
          observer.disconnect();
        }
      });
      observer.observe(stop.parentElement, { childList: true, subtree: true, attributes: true });
    }, { capture: true, once: true });
    return start;
  })()`);
  const draft = "next draft";
  await input.pressSequentially(draft, { delay: 30 });
  await turn.locator("pre code", { hasText: "line140 " }).waitFor();
  expect(await page.evaluate("document.getElementById('live').scrollTop")).toBe(at);
  expect(sent).toBeLessThan(lines.length);
  await page.getByRole("button", { name: "Interrupt", exact: true }).click();
  await page.getByRole("button", { name: "Send", exact: true }).waitFor();
  await turn.getByText(/the turn was interrupted/).waitFor();
  const { keys, stop, removed } = await page.evaluate("({ keys: window.qmLag, stop: window.qmStopMs, removed: window.qmStopRemovedMs })") as {
    keys: number[]; stop: number; removed: number;
  };
  console.log(`large stream: worst two-frame key ${Math.round(Math.max(...keys))} ms, Stop feedback ${Math.round(stop)} ms, removed ${Math.round(removed)} ms`);
  expect(keys).toHaveLength(draft.length);
  expect(Math.max(...keys)).toBeLessThan(KEY_MS);
  expect(stop).toBeLessThan(FRAME_MS);
  expect(removed).toBeGreaterThanOrEqual(stop);
  expect(await input.inputValue()).toBe(draft);
  expect(await turn.textContent()).not.toContain("Never shown.");
  expect(await page.evaluate("document.getElementById('live').scrollTop")).toBe(at);
  expect(fake.requests.length).toBe(before + 1);
}, 60_000);
