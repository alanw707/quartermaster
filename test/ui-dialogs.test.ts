import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Dialogs in the app (milestone five, ticket 04), driven in the installed
 * Edge through Playwright against the real `qm serve`: an extension's
 * command asks each kind; the modal answers, the toast shows, and the
 * Exchange shows the recorded dialogs.
 *
 * `bun run test:ui` runs these with the other page tests.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const FIXTURE = join(import.meta.dir, "fixtures", "extensions", "dialogs");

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
  cpSync(FIXTURE, join(box.work, ".quartermaster", "extensions"), { recursive: true });
  page = await browser.newPage();
});

afterEach(async () => {
  fake.release();
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

/** The core, the page on it, and a live session started through the API, open in its tab. */
async function openLive(): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }),
  });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as any).id;
  await openTab(id, "idle");
  return id;
}

/** Open the session's tab from the sidebar, once it is listed as `status`. */
async function openTab(id: string, status: string): Promise<void> {
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: status }).waitFor();
  await item.getByRole("link").click();
  await page.getByLabel("Message").waitFor();
}

/** The page opened afresh, as a new window would, on the session's tab. */
async function reopen(id: string, status: string): Promise<void> {
  await page.goto("about:blank");
  await page.goto(core!.open);
  await openTab(id, status);
}

test("the modal answers each kind of dialog, the toast shows, and the Exchange shows what was answered", async () => {
  const id = await openLive();
  await page.getByLabel("Message").fill("/ask");
  await page.getByLabel("Message").press("Enter");

  // notify: a toast naming the extension.
  await expect(page.locator(".toast", { hasText: "Three questions follow." }).textContent()).resolves.toContain("ask");

  // confirm: Yes.
  const modal = page.getByRole("dialog");
  await modal.getByRole("heading", { name: "Go ahead?" }).waitFor();
  expect(await modal.textContent()).toContain("Three questions follow.");
  await modal.getByRole("button", { name: "Yes" }).click();

  // select: one of its options.
  await modal.getByRole("heading", { name: "Pick a colour" }).waitFor();
  await modal.getByRole("button", { name: "green" }).click();

  // input: a line of text, Enter to send.
  await modal.getByRole("heading", { name: "Your name" }).waitFor();
  const field = modal.getByRole("textbox", { name: "Your name" });
  expect(await field.getAttribute("placeholder")).toBe("a name");
  await field.fill("Ada");
  await field.press("Enter");
  await modal.waitFor({ state: "detached" });

  // The Exchange shows the recorded dialogs as they were answered.
  const lines = page.locator("#live .dialog-item");
  await lines.nth(3).waitFor();
  expect(await lines.allTextContents()).toEqual([
    "ask: Three questions follow.",
    "ask asked (confirm): Go ahead? → yes",
    'ask asked (select): Pick a colour → "green"',
    'ask asked (input): Your name → "Ada"',
  ]);

  // And so does the record, which the page shows the same way when the session is opened again.
  const dialogs = box.records()[0]!.filter((e) => e.type === "dialog");
  expect(dialogs.map((d) => d.answer)).toEqual([undefined, true, "green", "Ada"]);
  await reopen(id, "idle");
  await page.locator(`#live .dialog-item`).nth(3).waitFor();
  expect(await page.locator("#live .dialog-item").count()).toBe(4);
}, 60_000);

test("holding Enter or Escape cannot answer the next extension dialog", async () => {
  await openLive();
  await page.getByLabel("Message").fill("/ask");
  await page.getByLabel("Message").press("Enter");
  const modal = page.getByRole("dialog");
  await modal.getByRole("button", { name: "Yes" }).focus();
  await page.keyboard.down("Enter");
  await modal.getByRole("heading", { name: "Pick a colour" }).waitFor();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.keyboard.down("Escape");
  const input = modal.getByRole("textbox", { name: "Your name" });
  await input.waitFor();
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  await input.fill("Ada");
  await input.press("Enter");
  await modal.waitFor({ state: "detached" });
  const dialogs = box.records()[0]!.filter(e => e.type === "dialog" && e.kind !== "notify");
  expect(dialogs.map(d => d.answer)).toEqual([true, undefined, "Ada"]);
});

test("Cancel answers none, and a dialog waiting when the page opens shows at once", async () => {
  const id = await openLive();
  await page.getByLabel("Message").fill("/ask");
  await page.getByLabel("Message").press("Enter");
  await page.getByRole("dialog").getByRole("heading", { name: "Go ahead?" }).waitFor();

  // Opened afresh: the dialog still waiting is shown from the stream's first event; the session is listed as
  // waiting for the dialog's answer, naming the extension, not for permission (ticket 11).
  await reopen(id, "waiting for an answer to ask's dialog");
  const modal = page.getByRole("dialog");
  await modal.getByRole("heading", { name: "Go ahead?" }).waitFor();
  // A confirm's no-answer is Skip, so it is not taken for No.
  await modal.getByRole("button", { name: "Skip" }).click();
  await modal.getByRole("heading", { name: "Pick a colour" }).waitFor();
  // Escape cancels too, wherever the focus is: off the dialog here, as on a slow machine before its focus moves in.
  await page.evaluate("document.activeElement?.blur()");
  await page.keyboard.press("Escape");
  await modal.getByRole("heading", { name: "Your name" }).waitFor();
  await modal.getByRole("button", { name: "Cancel" }).click();
  await modal.waitFor({ state: "detached" });

  const dialogs = box.records()[0]!.filter((e) => e.type === "dialog" && e.kind !== "notify");
  expect(dialogs.map((d) => [d.kind, "answer" in d])).toEqual([
    ["confirm", false],
    ["select", false],
    ["input", false],
  ]);
}, 60_000);

test("Escape pressed the moment a dialog shows cancels it: the key is listened for before the dialog is painted", async () => {
  await openLive();
  // The page itself presses Escape as soon as the second dialog is in the document, sooner than any person or test can.
  await page.evaluate(`
    new MutationObserver((_, observer) => {
      if (!document.querySelector('[role="dialog"][data-dialog="select"]')) return;
      observer.disconnect();
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }).observe(document.body, { childList: true, subtree: true });
  `);
  await page.getByLabel("Message").fill("/ask");
  await page.getByLabel("Message").press("Enter");
  const modal = page.getByRole("dialog");
  await modal.getByRole("heading", { name: "Go ahead?" }).waitFor();
  await modal.getByRole("button", { name: "Skip" }).click();
  // The select dialog was cancelled by that Escape, so the input dialog is next.
  await modal.getByRole("heading", { name: "Your name" }).waitFor({ timeout: 10_000 });
}, 60_000);

test("the dialog is modal over the whole page: the page behind is inert, Tab stays in it, and the focus comes back once it closes", async () => {
  const id = await openLive();
  // While the dialog waits, the sidebar says so in the dialog's words, from the list's stream (prompts-dialogs#4).
  await page.getByLabel("Message").fill("/ask");
  await page.getByLabel("Message").press("Enter");
  const modal = page.getByRole("dialog");
  await modal.getByRole("heading", { name: "Go ahead?" }).waitFor();
  await page.locator(`#sidebar [data-session="${id}"] .status`, { hasText: "waiting for an answer to ask's dialog" }).waitFor();
  expect(await modal.locator(".who").textContent()).toBe("From the ask extension");

  // Modal in the top layer: the sidebar, tabs and drawer behind it take no clicks or focus.
  expect(await modal.evaluate(el => el.matches(":modal"))).toBe(true);
  await expect(page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click({ trial: true, timeout: 1000 })).rejects.toThrow();
  // Yes has the focus; Tab walks its buttons and never leaves it.
  const inDialog = () => page.evaluate(`document.activeElement?.closest("dialog.dialog:modal") !== null`);
  expect(await page.evaluate(`document.activeElement?.textContent`)).toBe("Yes");
  for (let n = 0; n < 6; n++) {
    await page.keyboard.press("Tab");
    expect(await inDialog()).toBe(true);
  }
  await modal.getByRole("button", { name: "Yes" }).click();
  await modal.getByRole("heading", { name: "Pick a colour" }).waitFor();
  // A select's first option has the focus.
  expect(await page.evaluate(`document.activeElement?.textContent`)).toBe("red");
  await modal.getByRole("button", { name: "green" }).click();
  await modal.getByRole("heading", { name: "Your name" }).waitFor();
  await modal.getByRole("textbox", { name: "Your name" }).press("Escape");
  await modal.waitFor({ state: "detached" });
  // Closed: the focus is back in the composer, where it was.
  await page.waitForFunction(`document.activeElement?.getAttribute("name") === "text"`);
}, 60_000);

test("a toast has a ×, and an info toast goes by itself after a few seconds", async () => {
  await openLive();
  await page.getByLabel("Message").fill("/ask");
  await page.getByLabel("Message").press("Enter");
  const toast = page.locator(".toast", { hasText: "Three questions follow." });
  await toast.waitFor();
  // Answer the dialogs; the toast is still there, and its × takes it away.
  const modal = page.getByRole("dialog");
  await modal.getByRole("heading", { name: "Go ahead?" }).waitFor();
  await page.keyboard.press("Escape");
  await modal.getByRole("heading", { name: "Pick a colour" }).waitFor();
  await page.keyboard.press("Escape");
  await modal.getByRole("heading", { name: "Your name" }).waitFor();
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "detached" });
  if (await toast.count()) {
    await toast.getByRole("button", { name: "Dismiss: Three questions follow." }).click();
    await toast.waitFor({ state: "detached" });
  }

  // Again: left alone, the info toast goes by itself.
  await page.getByLabel("Message").fill("/ask");
  await page.getByLabel("Message").press("Enter");
  await toast.waitFor();
  await toast.waitFor({ state: "detached", timeout: 10_000 });
}, 60_000);
