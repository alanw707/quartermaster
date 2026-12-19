import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Phase 4, #111: a live session in a narrow or short pane, and the keyboard paths through it,
 * in the installed Edge against the real `qm serve` with the fake provider.
 *
 * An everyday row is one line of the conversation as it reads in everyday use: a message
 * sent, the "Worked for" line under it, or a one-line reply. Four of them fit when four whole
 * rows lie inside the visible part of the conversation (`#live`) above the composer, with
 * every control of the session head, the composer and the Tools panel at its full size and
 * inside the window.
 */

let browser: Browser;
let context: BrowserContext;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served;

beforeAll(async () => { browser = await chromium.launch({ channel: "msedge" }); });
afterAll(async () => { await browser.close(); });
beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
});
afterEach(async () => {
  await context?.close();
  await core.stop();
  await fake.stop();
  box.cleanup();
});

/** A page at `width` × `height` CSS pixels; `zoom` stands for browser zoom (1024 × 640 at 125% is 819 × 512). */
async function open(width: number, height: number, zoom = 1) {
  context = await browser.newContext({ viewport: { width: Math.round(width / zoom), height: Math.round(height / zoom) }, deviceScaleFactor: zoom });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(core.open);
}

/** A session with `turns` short exchanges, opened in its tab. */
async function conversation(turns: number) {
  const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" }) });
  expect(response.status).toBe(201);
  const { id } = await response.json() as { id: string };
  const compact = await page.locator("html").evaluate(root => root.ownerDocument.defaultView!.matchMedia("(max-width: 60rem)").matches);
  if (compact) await page.getByRole("button", { name: "Sessions and settings" }).click();
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  const input = page.locator("#composer textarea");
  for (let n = 1; n <= turns; n++) {
    // Cached reads keep the "no cache benefit" notice out: the rows are the everyday ones.
    fake.script({ chunks: [`Reply ${n}.`], usage: { input: 20, output: 5, cacheRead: 4000 } });
    await input.fill(`Message ${n}`);
    await input.press("Enter");
    await page.getByText(`Reply ${n}.`, { exact: true }).waitFor();
    await page.locator('#composer button[type="submit"]').waitFor();
  }
  return id;
}

/** Settle: finish the panes' entrance animations and wait two frames. */
async function settle() {
  await page.locator("html").evaluate(async root => { const document = root.ownerDocument, window = document.defaultView!;
    for (const animation of document.getAnimations()) if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
    await new Promise(r => window.requestAnimationFrame(() => window.requestAnimationFrame(r)));
  });
}

/** The conversation rows wholly inside the visible conversation, and what is clipped or shrunk. */
async function fit() {
  await settle();
  return page.locator("html").evaluate(root => { const document = root.ownerDocument, window = document.defaultView!;
    const live = document.querySelector("#live")!.getBoundingClientRect();
    const rows = [...document.querySelectorAll("#live .turn > :is(.item, .worked)")]
      .filter(row => { const r = row.getBoundingClientRect(); return r.height > 0 && r.top >= live.top - 1 && r.bottom <= live.bottom + 1; })
      .map(row => row.innerText.replace(/\s+/g, " ").trim());
    const controls = [...document.querySelectorAll(".window-bar button, .session-head :is(button, summary), #composer :is(button, select), #drawer .analysis-nav :is(button, select)")]
      .filter(el => el.getClientRects().length > 0 && window.getComputedStyle(el).visibility !== "hidden");
    const clipped = controls.filter(el => {
      const r = el.getBoundingClientRect();
      if (r.left < -1 || r.top < -1 || r.right > window.innerWidth + 1 || r.bottom > window.innerHeight + 1) return true;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !hit || !(hit === el || el.contains(hit) || hit.contains(el));
    }).map(el => el.getAttribute("aria-label") || el.innerText.trim());
    const sizes = Object.fromEntries([...document.querySelectorAll("#composer :is(button, select)")]
      .filter(el => el.getClientRects().length > 0)
      .map(el => [el.getAttribute("aria-label") || el.innerText.trim(), Math.round(el.getBoundingClientRect().height)]));
    return { rows, clipped, sizes, overflow: document.documentElement.scrollWidth > window.innerWidth };
  });
}

test("four everyday rows fit at 1024 × 640 beside the Tools panel and at 125% zoom, with no control clipped or shrunk", async () => {
  await open(1440, 900);
  await conversation(4);
  const wide = await fit();
  // The width the full-size controls are measured at.
  expect(wide.clipped).toEqual([]);
  const cases: { name: string; width: number; height: number; zoom?: number; tools: boolean }[] = [
    { name: "split panes", width: 1024, height: 640, tools: true },
    { name: "chat only", width: 1024, height: 640, tools: false },
    { name: "125% zoom", width: 1024, height: 640, zoom: 1.25, tools: false },
  ];
  const seen: unknown[] = [];
  for (const c of cases) {
    await context.close();
    await open(c.width, c.height, c.zoom);
    await conversation(4);
    if (c.tools) {
      await page.getByRole("button", { name: "Tools panel" }).click();
      await page.locator("#drawer").waitFor();
    }
    const now = await fit();
    const shrunk = Object.entries(now.sizes).filter(([name, height]) => name in wide.sizes && (height as number) < (wide.sizes[name] as number)).map(([name]) => name);
    seen.push({ case: c.name, rows: now.rows.length >= 4 ? 4 : now.rows, clipped: now.clipped, shrunk, overflow: now.overflow });
  }
  // Every case is measured before any is judged, so a failure shows them all.
  expect(seen).toEqual(cases.map(c => ({ case: c.name, rows: 4, clipped: [], shrunk: [], overflow: false })));
}, 90_000);

/** Where the focused element is: the page's regions in reading order. */
const where = () => page.locator("html").evaluate(root => { const document = root.ownerDocument, window = document.defaultView!;
  const el = document.activeElement;
  if (!el || el === document.body) return "none";
  if (el.matches(".skip-link")) return "skip";
  if (el.closest("#sidebar")) return "sidebar";
  if (el.closest(".pane-grip.left")) return "sidebar";
  if (el.closest(".window-bar")) return "bar";
  if (el.closest(".session-head")) return "head";
  if (el.closest(".live-body")) return "conversation";
  if (el.closest(".live-foot")) return "foot";
  if (el.closest("#drawer, .pane-grip.right")) return "drawer";
  return "other:" + el.tagName;
});

/** Put the focus at the top of the page, as a fresh load does: the next Tab is the page's first stop. */
const top = () => page.locator("html").evaluate(root => { const document = root.ownerDocument, window = document.defaultView!;
  const body = document.body;
  body.tabIndex = -1;
  body.focus();
  body.removeAttribute("tabindex");
});

test("the message is two keys from the top of the page, and every stop is named, outlined and in reading order", async () => {
  await open(1024, 640);
  await conversation(4);
  await page.getByRole("button", { name: "Tools panel" }).click();
  await page.locator("#drawer").waitFor();
  await settle();
  await top();
  const message = page.getByRole("textbox", { name: "Message" });
  // The first stop skips to the message: it shows when focused, and Enter moves there.
  await page.keyboard.press("Tab");
  const skip = page.locator(".skip-link");
  expect(await skip.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
  expect(await skip.innerText()).toBe("Skip to message");
  const shown = await skip.evaluate(el => { const r = el.getBoundingClientRect(); return r.width > 20 && r.height > 10 && r.top >= 0 && r.left >= 0; });
  expect(shown).toBe(true);
  await page.keyboard.press("Enter");
  expect(await message.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);

  // A full pass from the top: every stop named and visibly focused, the regions in reading order.
  await top();
  const regions: string[] = [];
  const problems: string[] = [];
  let tabsToMessage = 0;
  for (let n = 1; n <= 80; n++) {
    await page.keyboard.press("Tab");
    const region = await where();
    if (region === "none") break;
    const stop = await page.locator("html").evaluate(root => { const document = root.ownerDocument, window = document.defaultView!;
      const el = document.activeElement;
      const labels = (el).labels;
      const name = el.getAttribute("aria-label") || (el.getAttribute("aria-labelledby") && document.getElementById(el.getAttribute("aria-labelledby")!)?.textContent)
        || (labels && labels.length ? labels[0]!.textContent : "") || el.textContent || el.getAttribute("title") || "";
      // A visible focus: the element's own ring, or its box's (the message is outlined by the composer around it).
      const ring = (node: typeof el) => { const s = window.getComputedStyle(node); return (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== "none"; };
      const box = el.closest(".composer-box");
      return { name: name.trim(), focused: ring(el) || (!!box && ring(box)), message: el.id === "field-message" };
    });
    if (!stop.name) problems.push(`stop ${n} in ${region} has no name`);
    if (!stop.focused) problems.push(`stop ${n} (${stop.name}) shows no focus`);
    if (stop.message && !tabsToMessage) tabsToMessage = n;
    if (regions.at(-1) !== region) regions.push(region);
  }
  console.log("#111 keyboard", JSON.stringify({ tabsToMessage, regions, problems }));
  expect(problems).toEqual([]);
  expect(regions).toEqual(["skip", "sidebar", "bar", "head", "conversation", "foot", "drawer"]);
  // Without the skip link the message is many stops in: past the sidebar, the tabs, the session's actions and every turn.
  expect(tabsToMessage).toBeGreaterThan(10);
  // The conversation is a named region that screen readers can jump to.
  expect(await page.getByRole("region", { name: "Conversation" }).count()).toBe(1);
}, 60_000);

test("Escape closes Session details and the End session question, giving the focus back to what opened them", async () => {
  await open(1024, 640);
  await conversation(1);
  const details = page.locator(".session-head details");
  const summary = details.locator("summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  expect(await details.getAttribute("open")).not.toBeNull();
  await page.keyboard.press("Escape");
  expect(await details.getAttribute("open")).toBeNull();
  expect(await summary.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);

  const end = page.getByRole("button", { name: "End session" });
  await end.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("group", { name: "End session?" }).waitFor();
  // The focus follows the question at once, so an Escape pressed right away reaches it.
  expect(await page.getByRole("button", { name: "Yes" }).evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
  await page.keyboard.press("Escape");
  await page.getByRole("group", { name: "End session?" }).waitFor({ state: "detached" });
  expect(await end.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);

  // The Tools panel already closes on Escape and returns the focus to its toggle; kept so.
  const toggle = page.getByRole("button", { name: "Tools panel" });
  await toggle.click();
  await page.locator("#drawer .analysis-close").focus();
  await page.keyboard.press("Escape");
  await page.locator("#drawer").waitFor({ state: "detached" });
  expect(await toggle.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
  expect(fake.requests).toHaveLength(1);
}, 30_000);
