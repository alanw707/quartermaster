import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { blankPlan } from "../src/studio.ts";
import { screenshot } from "./chat-image-fixture.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The composer (milestone four, ticket 10), driven in the installed Edge
 * through Playwright against the real `qm serve` with the fake provider:
 * Enter and Shift+Enter, `@` completion of the session's files, ↑ through
 * the earlier messages, and slash commands from the core's list.
 *
 * `bun run test:ui` runs these with the other page tests.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

const HANDOFF = [
  "## Goal\nRename the widget.",
  "## Done so far\nFound the widget in src/widget.ts.",
  "## Decisions made\nNone.",
  "## Files involved\nsrc/widget.ts",
  "## Next steps\nRename it.",
  "## Open questions\nNone.",
].join("\n\n");

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;
/** Every API call the page made, in order. */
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
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" }),
  });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as any).id;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();
  await composer().waitFor();
  return id;
}

// The session tab also includes the first prompt, which may contain “message”.
const composer = () => page.getByRole("textbox", { name: "Message", exact: true });
/**
 * Wait until the composer is empty: it is cleared when the send's request returns,
 * which can come after the session's stream has already shown what was sent.
 */
const cleared = () => page.waitForFunction('document.querySelector("#composer textarea")?.value === ""', undefined, { timeout: 5_000 });

/** Wait until a menu's options read `texts`: each key typed asks again, and only the last answer stays. */
async function shows(options: Locator, texts: string[]): Promise<void> {
  for (const deadline = Date.now() + 5_000; ; await Bun.sleep(25)) {
    const shown = await options.allTextContents();
    if (JSON.stringify(shown) === JSON.stringify(texts)) return;
    if (Date.now() > deadline) expect(shown).toEqual(texts);
  }
}
/** The messages the fake provider was sent, in its last request, as text. */
const lastUserText = () => {
  const messages = fake.requests.at(-1)!.json.messages as any[];
  const last = messages.at(-1)!;
  return typeof last.content === "string" ? last.content : last.content.map((part: any) => part.text ?? "").join("");
};

test("Escape dismisses completion first, then interrupts only the reply and preserves the draft", async () => {
  fake.script({ chunks: ["Still running", " finished."], holdLast: true });
  const id = await openLive();
  const interrupt = `POST /api/sessions/${id}/interrupt`;
  await composer().fill("Start");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await page.locator("#live").getByText("Still running").waitFor();
  await cleared();
  await page.keyboard.type("/");
  await page.locator("#completions").waitFor();
  await page.keyboard.down("Escape");
  await page.locator("#completions").waitFor({ state: "detached" });
  await page.keyboard.down("Escape"); // auto-repeat from the key that closed the menu
  await page.keyboard.up("Escape");
  await page.keyboard.press("Shift+Escape");
  expect(asked).not.toContain(interrupt);
  expect(await composer().inputValue()).toBe("/");
  await composer().fill("unsent draft");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 5000 });
  expect(asked.filter(request => request === interrupt)).toHaveLength(1);
  expect(await composer().inputValue()).toBe("unsent draft");
  expect(fake.requests).toHaveLength(1);
}, 30000);

test("Enter sends and Shift+Enter makes a new line; while a turn runs the composer stays editable and Enter redirects a held reply", async () => {
  fake.script({ chunks: ["First ", "reply."], holdLast: true }, { chunks: ["Second reply."] });
  await openLive();

  await composer().click();
  await page.keyboard.type("line one");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("line two");
  expect(await composer().inputValue()).toBe("line one\nline two");
  await page.keyboard.press("Enter");
  await page.locator("#live").getByText("First").waitFor();
  await cleared();
  expect(lastUserText()).toBe("line one\nline two");

  // A steer must reach the next request before the held stream is released.
  expect(await composer().isEditable()).toBe(true);
  await page.keyboard.type("next");
  // While a turn runs the submit button steers it (the UI polish pass); there is no Send.
  await page.getByRole("button", { name: "Steer", exact: true }).waitFor();
  expect(await page.getByRole("button", { name: "Send", exact: true }).count()).toBe(0);
  await page.keyboard.press("Enter");
  await page.locator("#live").getByText("Second reply.").waitFor({ timeout: 5000 });
  await cleared();
  expect(fake.requests).toHaveLength(2);
  expect(await page.locator("#queue .chip-text").count()).toBe(0);
  fake.release();
  expect(lastUserText()).toBe("next");
}, 30_000);

test("@ completes paths in the session's folder by keyboard alone, and the mention is sent as the path text", async () => {
  const put = (path: string) => {
    mkdirSync(join(box.work, path, ".."), { recursive: true });
    writeFileSync(join(box.work, path), "x\n");
  };
  writeFileSync(join(box.work, ".gitignore"), "*.log\n");
  put("src/app.ts");
  put("src/apply.ts");
  put("src/lib/util.ts");
  put("notes.log");
  fake.script({ chunks: ["Looked."] });
  await openLive();

  const menu = page.getByRole("listbox", { name: "Files" });
  const options = menu.getByRole("option");
  await composer().click();
  await page.keyboard.type("look at @src/ap");
  await shows(options, ["src/app.ts", "src/apply.ts"]);
  expect(await options.first().getAttribute("aria-selected")).toBe("true");
  // ↓ moves the choice (and wraps); Enter picks it.
  await page.keyboard.press("ArrowDown");
  expect(await options.nth(1).getAttribute("aria-selected")).toBe("true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  expect(await composer().inputValue()).toBe("look at @src/apply.ts ");
  await menu.waitFor({ state: "detached" });

  // A folder picked with Tab goes on to its entries; ignored files never show.
  await page.keyboard.type("and @");
  await options.first().waitFor();
  expect(await options.allTextContents()).not.toContain("notes.log");
  await page.keyboard.type("src/l");
  await shows(options, ["src/lib/", "src/lib/util.ts"]);
  await page.keyboard.press("Tab");
  expect(await composer().inputValue()).toBe("look at @src/apply.ts and @src/lib/");
  await menu.getByRole("option", { name: "src/lib/util.ts" }).waitFor();
  // Esc closes the menu; Enter then sends.
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  expect(await composer().inputValue()).toBe("look at @src/apply.ts and @src/lib/");
  await page.keyboard.press("Enter");
  await page.locator("#live").getByText("Looked.").waitFor();
  expect(lastUserText()).toBe("look at @src/apply.ts and @src/lib/");
  expect(asked.filter((a) => a.endsWith("/files")).length).toBeGreaterThan(0);
}, 30_000);

test("↑ in an empty composer walks back through the session's messages, ↓ forward, and the walk survives a tab switch", async () => {
  fake.script({ chunks: ["One."] }, { chunks: ["Two."] });
  const id = await openLive();
  await composer().click();
  await page.keyboard.type("first message");
  await page.keyboard.press("Enter");
  await page.locator("#live").getByText("One.").waitFor();
  await page.keyboard.type("second");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("on two lines");
  await page.keyboard.press("Enter");
  await page.locator("#live").getByText("Two.").waitFor();
  await page.getByRole("button", { name: "Send" }).and(page.locator(":enabled")).waitFor();

  await page.keyboard.press("ArrowUp");
  expect(await composer().inputValue()).toBe("second\non two lines");
  // The caret is on the last line: ↑ moves within the message, then on back.
  await page.keyboard.press("ArrowUp");
  expect(await composer().inputValue()).toBe("second\non two lines");
  await page.keyboard.press("ArrowUp");
  expect(await composer().inputValue()).toBe("first message");
  await page.keyboard.press("ArrowUp");
  expect(await composer().inputValue()).toBe("first message");

  // Another tab and back: the walk is where it was.
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder").waitFor();
  await page.locator(`#tabs [data-session="${id}"]`).locator("button[aria-pressed]").click();
  expect(await composer().inputValue()).toBe("first message");
  await composer().focus();
  await page.keyboard.press("ArrowDown");
  expect(await composer().inputValue()).toBe("second\non two lines");
  await page.keyboard.press("ArrowDown");
  expect(await composer().inputValue()).toBe("");

  // Text being written is never replaced by ↑.
  await page.keyboard.type("draft");
  await page.keyboard.press("ArrowUp");
  expect(await composer().inputValue()).toBe("draft");
}, 30_000);

test("/handoff from the composer drafts a Handoff, as Hand off does; the commands are the core's", async () => {
  fake.script(
    { chunks: ["Found it in src/widget.ts."], usage: { input: 1000, output: 100 } },
    { chunks: [HANDOFF], usage: { input: 1200, output: 300 } },
  );
  await openLive();
  await composer().click();
  await page.keyboard.type("find the widget");
  await page.keyboard.press("Enter");
  await page.locator("#live").getByText("Found it in src/widget.ts.").waitFor();
  await page.getByRole("button", { name: "Hand off" }).and(page.locator(":enabled")).waitFor();

  // `/` offers the core's commands.
  const menu = page.getByRole("listbox", { name: "Commands" });
  await page.keyboard.type("/");
  await menu.getByRole("option").first().waitFor();
  expect(await menu.locator(".choice").allTextContents()).toEqual(["/handoff", "/end", "/refresh-skills", "/verify", "/workflow", "/retro"]);
  // An unknown command is refused and kept.
  await page.keyboard.type("nope");
  await menu.waitFor({ state: "detached" });
  await page.keyboard.press("Enter");
  await page.locator("#composer").getByText("/nope is not a command here; there are /handoff, /end, /refresh-skills, /verify, /workflow, /retro.").waitFor();
  expect(await composer().inputValue()).toBe("/nope");

  await composer().fill("");
  await page.keyboard.type("/ha");
  await menu.getByRole("option", { name: /\/handoff/ }).waitFor();
  await page.keyboard.press("Enter");
  expect(await composer().inputValue()).toBe("/handoff");
  await page.keyboard.press("Enter");

  const live = page.locator("#live");
  await live.getByText("Handoff requested by Quartermaster").waitFor();
  const text = page.getByLabel("Handoff text");
  await text.waitFor();
  expect(await text.inputValue()).toBe(HANDOFF);
  // Attached: the live session-end line folds into the finished turn (ADR-0017), unlike a past session's.
  await live.getByText("Session ended with a Handoff").waitFor();
  expect(asked.some((a) => /^GET \/api\/sessions\/[^/]+\/commands$/.test(a))).toBe(true);
  expect(asked.some((a) => /^POST \/api\/sessions\/[^/]+\/commands\/handoff$/.test(a))).toBe(true);
  // Drafted as the button drafts: the same two requests, the second asking for the Handoff.
  expect(fake.requests).toHaveLength(2);
  expect(JSON.stringify(fake.requests[1]!.json.messages)).toContain("Handoff");
}, 30_000);

test("a skill is a command in the composer: offered with its argument hint, and run as /name args (ticket 06)", async () => {
  const skill = join(box.work, ".agents", "skills", "review", "SKILL.md");
  mkdirSync(join(skill, ".."), { recursive: true });
  writeFileSync(skill, "---\nname: review\ndescription: Review a change\nargument-hint: <file>\n---\nReview $1 for bugs.\n");
  fake.script({ chunks: ["Looks fine."] });
  await openLive();
  await composer().click();

  const menu = page.getByRole("listbox", { name: "Commands" });
  // "/rev": "/re" also offers /retro (ticket 10), first.
  await page.keyboard.type("/rev");
  const option = menu.getByRole("option", { name: /\/review/ });
  await option.waitFor();
  expect(await option.textContent()).toContain("<file> — Review a change");
  await page.keyboard.press("Enter");
  expect(await composer().inputValue()).toBe("/review ");
  await page.keyboard.type("src/app.ts");
  await page.keyboard.press("Enter");

  const live = page.locator("#live");
  // What was typed shows as the developer's message, then the reply.
  await live.getByText("/review src/app.ts").waitFor();
  await live.getByText("Looks fine.").waitFor();
  expect(asked.some((a) => /^POST \/api\/sessions\/[^/]+\/commands\/review$/.test(a))).toBe(true);
  const last = fake.requests[0]!.json.messages.at(-1);
  expect(last.content.map((c: any) => c.text).join("")).toBe("Review src/app.ts for bugs.");
}, 30_000);

test("/refresh-skills makes a newly installed skill usable in the same chat", async () => {
  fake.script({ chunks: ["Skill ran."] });
  await openLive();
  await composer().click();
  const skill = join(box.home, "skills", "newly-installed", "SKILL.md");
  mkdirSync(join(skill, ".."), { recursive: true });
  writeFileSync(skill, "---\nname: newly-installed\ndescription: Test a refreshed skill\n---\nRun the refreshed skill.\n");

  await composer().fill("/refresh-skills");
  await composer().press("Control+Enter");
  await page.getByText("Refreshed skill commands (1 available).").waitFor({ timeout: 5000 });
  expect(fake.requests).toHaveLength(0);
  await composer().fill("/newly-installed");
  await composer().press("Control+Enter");
  await page.getByText("Skill ran.").waitFor({ timeout: 5000 });
  expect(JSON.stringify(fake.requests[0]!.json.messages)).toContain("Run the refreshed skill.");
  expect(JSON.stringify(fake.requests[0]!.json.system)).not.toContain("newly-installed");
}, 30_000);

test("Progress raises exhausted goal limits and resumes the same run", async () => {
  const id = await openLive();
  fake.script({ chunks: ["Completed initial work."] });
  const path = "/api/sessions/" + id + "/run";
  const started = await core!.api(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "start", plan: { ...blankPlan("goal"), request: "Finish work", criteria: "Show evidence", requests: 1 } }),
  });
  expect(started.status).toBe(202);
  const runId = ((await started.json()) as any).progress.id;
  await page.locator('.run-bar[data-status="blocked"]').getByRole("button", { name: "Progress" }).click();
  await page.getByRole("button", { name: "Adjust limits" }).click();
  await page.getByLabel("Request limit", { exact: true }).fill("150");
  await page.getByLabel("Time limit (minutes)", { exact: true }).fill("60");
  fake.script({ chunks: [JSON.stringify({ verdict: "met", evidence: ["Confirmed result."] })] });
  await page.getByRole("button", { name: "Resume with limits" }).click();
  await page.locator('.run-bar[data-status="complete"]').getByText("2/150 requests").waitFor();
  expect((await core!.json(path)).desktopRun).toMatchObject({ id: runId, used: 2, attempt: 1, plan: { minutes: 60, requests: 150 } });
}, 30_000);

test("double submission and a late acknowledgement cannot duplicate a message or erase the next draft", async () => {
  fake.script({ chunks: ["Answer", "."], holdLast: true });
  const id = await openLive();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/messages", async route => {
    const response = await route.fetch();
    await pending;
    await route.fulfill({ response });
  });
  const acknowledged = page.waitForResponse(r => r.url().endsWith("/messages"));
  try {
    await composer().fill("Start only once");
    await composer().press("Enter");
    await composer().press("Enter");
    await composer().fill("My next draft");
    await page.locator(".stop-turn").waitFor();
  } finally {
    release();
  }
  await acknowledged;
  await page.locator(".stop-turn").click();
  await page.getByRole("button", { name: "Send", exact: true }).waitFor();
  expect(await composer().inputValue()).toBe("My next draft");
  expect(asked.filter(line => line === "POST /api/sessions/" + id + "/messages")).toHaveLength(1);
  expect(asked.filter(line => line.endsWith("/queue"))).toHaveLength(0);
});

test("narrow session controls stay separate and navigation returns focus on Escape", async () => {
  await openLive();
  for (const width of [720, 410]) {
    await page.setViewportSize({ width, height: 760 });
    const trigger = page.getByRole("button", { name: "Sessions and settings" });
    await trigger.click();
    await page.locator("#sidebar").waitFor();
    await page.keyboard.press("Escape");
    expect(await trigger.evaluate((el: any) => el.ownerDocument.activeElement === el)).toBe(true);
    const obscured = await page.locator("#composer button:visible, #view header button:visible").evaluateAll(nodes =>
      nodes.filter((node: any) => {
        const r = node.getBoundingClientRect();
        return !node.contains(node.ownerDocument.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }).map(n => n.textContent));
    expect(obscured).toEqual([]);
    await composer().fill("Still usable");
  }
});

test("analysis tabs fit and support keyboard navigation across the drawer", async () => {
  await openLive();
  await page.getByRole("button", { name: "Details" }).click();
  const list = page.locator(".drawer-tabs");
  const first = list.getByRole("tab", { name: "Usage" });
  await first.focus();
  await page.keyboard.press("ArrowRight");
  expect(await list.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true");
  await page.keyboard.press("End");
  expect(await list.getByRole("tab", { name: "Proposals" }).getAttribute("aria-selected")).toBe("true");
  await page.keyboard.press("Home");
  expect(await first.getAttribute("aria-selected")).toBe("true");
  for (const width of [1140, 720, 410]) {
    await page.setViewportSize({ width, height: 780 });
    expect(await list.evaluate((el: any) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await first.press("Escape");
  await page.locator("#drawer").waitFor({ state: "hidden" });
  expect(await page.locator("#drawer-toggle").evaluate((el: any) => el === el.ownerDocument.activeElement)).toBe(true);
});

test("pick, remove and paste a screenshot; send it with a caption and see it after reload", async () => {
  fake.script({ chunks: ["I see the screenshot."] });
  const id = await openLive();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Attach screenshot" }).click(),
  ]);
  await chooser.setFiles({ name: "screen.png", mimeType: "image/png", buffer: screenshot });
  const preview = page.getByAltText("Screenshot preview");
  await preview.waitFor();
  await page.getByRole("button", { name: "Remove screenshot" }).click();
  await preview.waitFor({ state: "detached" });
  await composer().evaluate((area, bytes) => {
    const { DataTransfer, ClipboardEvent } = globalThis as any;
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], "pasted.png", { type: "image/png" }));
    area.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  }, [...screenshot]);
  await preview.waitFor();
  await composer().fill("What is 0% here?");
  await composer().press("Enter");
  await page.getByAltText("Attached screenshot").waitFor();
  await page.getByText("I see the screenshot.", { exact: true }).waitFor();
  const content = fake.requests.at(-1)!.json.messages.at(-1).content;
  expect(content).toContainEqual(expect.objectContaining({ type: "text", text: "What is 0% here?" }));
  expect(content).toContainEqual(expect.objectContaining({ type: "image", source: expect.objectContaining({ data: screenshot.toString("base64") }) }));
  await page.goto("about:blank");
  await page.goto(core!.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click({ timeout: 5_000 });
  await page.getByAltText("Attached screenshot").waitFor({ timeout: 5_000 });
}, 30_000);

test("a screenshot alone protects a draft and a new session offers all three work modes", async () => {
  const id = await openLive();
  for (const [choice, selected] of [["Run a workflow", "Workflows"], ["Set a goal", "Set goal"], ["Delegate", "Delegate"]] as const) {
    await page.locator(".session-start").getByRole("button", { name: new RegExp(choice) }).click({ timeout: 4000 });
    await page.locator("dialog.studio nav").getByRole("button", { name: selected, pressed: true }).waitFor({ timeout: 4000 });
    await page.keyboard.press("Escape");
  }
  await page.locator("#composer input[type=file]").setInputFiles({ name: "draft.png", mimeType: "image/png", buffer: screenshot });
  await page.getByAltText("Screenshot preview").waitFor({ timeout: 5000 });
  await page.locator(`#tabs [data-session="${id}"] .close`).click();
  await page.getByRole("button", { name: "Keep editing" }).click({ timeout: 3000 });
  expect(await page.getByAltText("Screenshot preview").isVisible()).toBe(true);
  expect(fake.requests).toHaveLength(0);
}, 25000);

test("Ctrl+K finds sessions on narrow screens and Escape clears then returns focus", async () => {
  const id = await openLive();
  await page.setViewportSize({ width: 750, height: 640 });
  await page.keyboard.press("Control+k");
  const search = page.getByRole("searchbox", { name: "Find sessions" });
  await search.waitFor({ timeout: 4000 });
  await page.waitForFunction('document.activeElement?.id === "find-session"', undefined, { timeout: 3000 });
  await search.fill("no such session");
  await page.getByText("No sessions found").waitFor({ timeout: 3000 });
  await page.keyboard.press("Escape");
  expect(await search.inputValue()).toBe("");
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden", timeout: 3000 });
  expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe("Sessions and settings");
  await page.keyboard.press("Control+k");
  await search.fill(id);
  await search.press("Enter");
  await search.waitFor({ state: "hidden", timeout: 3000 });
  expect(await composer().isVisible()).toBe(true);
}, 20000);

for (const action of ["Steer", "Queue"]) test(action + " delivers a screenshot during a reply", async () => {
  fake.script({ chunks: ["Still running", " finished."], holdLast: true }, { chunks: ["Screenshot received."] });
  await openLive();
  await composer().fill("Start");
  await composer().press("Enter");
  await page.locator("#live").getByText("Still running", { exact: true }).waitFor();
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Attach screenshot" }).click()]);
  await chooser.setFiles({ name: "screen.png", mimeType: "image/png", buffer: screenshot });
  await page.getByAltText("Screenshot preview").waitFor();
  if (action === "Steer") await composer().fill("Check this");
  await page.getByRole("button", { name: action, exact: true }).click();
  if (action === "Queue") {
    await page.getByAltText("Queued screenshot").waitFor();
    expect(fake.requests.length).toBe(1);
  }
  fake.release();
  await page.getByAltText("Attached screenshot").waitFor();
  await page.locator("#live").getByText("Screenshot received.", { exact: true }).waitFor();
  const content = fake.requests.at(-1)!.json.messages.at(-1).content;
  expect(content).toContainEqual(expect.objectContaining({ type: "image", source: expect.objectContaining({ data: screenshot.toString("base64") }) }));
  if (action === "Steer") expect(content).toContainEqual(expect.objectContaining({type:"text",text:"Check this"}));
}, 25000);
