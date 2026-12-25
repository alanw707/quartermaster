import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { screenshot } from "./chat-image-fixture.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { startFakeRegistry, type FakeRegistry } from "./fake-registry.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The sidebar with many sessions and an update under way, driven in the
 * installed Edge through Playwright against the real `qm serve`: only the
 * sessions scroll, a folder's collapse stays with it as the groups reorder,
 * and the update banner keeps its Cancel while an update waits.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

let browser: Browser;
let page: Page;
let box: Sandbox;
let registry: FakeRegistry;
let fake: FakeProvider;
let core: Served | undefined;
let launcher: string;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  box = sandbox();
  registry = startFakeRegistry({ latest: "0.3.0" });
  fake = startFakeProvider();
  const root = join(box.home, "..");
  launcher = join(root, "launcher-bin");
  mkdirSync(launcher, { recursive: true });
  writeFileSync(join(launcher, "update.js"), `require("node:fs").writeFileSync(require("node:path").join(__dirname, "ran"), "yes");\n`);
  writeFileSync(join(root, "user.npmrc"), "");
  await box.run(["login", "anthropic"], KEY + "\n");
  page = await browser.newPage();
});

afterEach(async () => {
  fake.release();
  await page.close();
  await core?.stop();
  core = undefined;
  await registry.stop();
  await fake.stop();
  box.cleanup();
});

async function open() {
  const root = join(box.home, "..");
  core = await serve(box, {
    QM_INSTALL: "npm",
    QM_INSTALL_VERSION: "0.2.0",
    QM_INSTALL_PREFIX: join(root, "npm-prefix"),
    QM_INSTALL_LAUNCHER: launcher,
    QM_INSTALL_NODE: process.execPath,
    NPM_CONFIG_USERCONFIG: join(root, "user.npmrc"),
    npm_config_registry: registry.url,
    QM_ANTHROPIC_BASE_URL: fake.url,
    QM_RETRY_BASE_MS: "0",
    QM_NO_BROWSER: "1",
  });
  await page.goto(core.open);
}

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function startByApi(cwd = box.work): Promise<string> {
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd, permissionLevel: "ask" });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as any).id as string;
  await page.locator(`#sidebar [data-session="${id}"]`).waitFor({ state: "attached" });
  return id;
}

const banner = () => page.locator("#sidebar .update-banner");
const group = (folder: string) => page.locator("#sidebar .folder-group", { has: page.locator(`summary[title="${folder.replace(/\\/g, "\\\\")}"]`) });

function seed(id: string, cwd: string, link?: Record<string, unknown>, ended = true) {
  mkdirSync(join(box.home, "sessions"), { recursive: true });
  const rows = [{ type: "session_start", sessionId: id, cwd, model: "test" },
    ...(link ? [{ type: "started_from", ...link }] : []),
    { type: "user_message", message: { content: id } },
    ...(ended ? [{ type: "session_end", reason: "user_exit" }] : [])];
  writeFileSync(join(box.home, "sessions", id + ".jsonl"), rows.map((e, seq) => JSON.stringify({ ...e, seq, time: "2026-01-01T12:00:00Z" })).join("\n") + "\n");
}
const childOf = (chief: string) => ({ kind: "brief", chief, job: 1, toolCallId: "delegate" });
const inTrash = (id: string) => existsSync(join(box.home, "trash", "sessions", id + ".jsonl"));

test("the delete confirmation stays when the window narrows and hides the sidebar", async () => {
  await open();
  const id = await startByApi();
  const row = page.locator(`#sidebar [data-session="${id}"]`);
  await row.hover();
  await row.locator(".delete-session").click();
  const modal = page.getByRole("dialog", { name: "Delete session?" });
  await modal.waitFor();
  await page.setViewportSize({ width: 320, height: 640 });
  await modal.getByRole("button", { name: "Cancel" }).click({ timeout: 3000 });
  await modal.waitFor({ state: "detached" });
}, 30000);

test("a collision after preview refuses Trash without ending the live Chief", async () => {
  await open();
  const id = await startByApi();
  const row = page.locator(`#sidebar [data-session="${id}"]`);
  await row.hover();
  await row.locator(".delete-session").click();
  const modal = page.getByRole("dialog", { name: "Delete session?" });
  await modal.getByRole("button", { name: "Preview storage" }).click();
  await modal.getByText(/logical bytes/).waitFor({ timeout: 5000 });
  const trash = join(box.home, "trash", "sessions");
  mkdirSync(trash, { recursive: true });
  writeFileSync(join(trash, id + ".draft.txt"), "older draft");
  await modal.getByRole("button", { name: "Stop and delete" }).click();
  await modal.getByText(/Trash already contains/).waitFor({ timeout: 5000 });
  expect(inTrash(id)).toBe(false);
  const sessions = (await core!.json("/api/sessions")).sessions;
  expect(sessions.find((s: { id: string }) => s.id === id)?.status).toBe("running");
}, 30_000);

test("preview checks selected sidecars and clears stale totals without moving anything", async () => {
  seed("parent", box.work);
  seed("child", box.work, childOf("parent"));
  const dir = join(box.home, "sessions");
  writeFileSync(join(dir, "child.draft.txt"), "private text");
  mkdirSync(join(dir, "parent.outputs"));
  writeFileSync(join(dir, "parent.outputs", "output.txt"), "private output");
  await open();
  const item = page.locator('#sidebar [data-session="parent"]');
  await item.hover();
  await item.locator(".delete-session").click();
  const modal = page.getByRole("dialog", { name: "Delete session?" });
  const preview = modal.getByRole("button", { name: "Preview storage" });
  await preview.click();
  await modal.getByText(/Saved drafts: 0 · Output files: 1/).waitFor();
  await modal.getByRole("checkbox").check();
  expect(await modal.getByText(/Saved drafts: 0/).count()).toBe(0);
  await preview.click();
  await modal.getByText(/Saved drafts: 1 · Output files: 1/).waitFor();
  expect(await modal.textContent()).not.toContain("private");
  writeFileSync(join(dir, "child.draft.txt"), "a draft saved after review");
  await modal.getByRole("button", { name: "Delete", exact: true }).click();
  await modal.getByText(/Stored evidence changed/).waitFor({ timeout: 5000 });
  expect(inTrash("child")).toBe(false);
  await modal.getByRole("button", { name: "Cancel" }).click();
  expect(inTrash("parent")).toBe(false);
  expect(existsSync(join(dir, "child.draft.txt"))).toBe(true);
  expect((await post("/api/session-trash/preview", { ids: ["../outside"] })).status).toBe(400);
}, 30000);

test("a pinned, interrupted Chief warns before Trash and the preview counts it as interrupted, read-only", async () => {
  seed("halted", box.work, undefined, false);
  seed("helper", box.work, childOf("halted"));
  writeFileSync(join(box.home, "sidebar.json"), JSON.stringify({ sessions: {}, folders: {}, pins: ["halted"] }));
  await open();
  const item = page.locator('#sidebar [data-session="halted"]').first();
  await item.hover();
  await item.locator(".delete-session").click();
  const modal = page.getByRole("dialog", { name: "Delete session?" });
  await modal.getByText("Includes a pinned conversation.").waitFor();
  await modal.getByRole("button", { name: "Preview storage" }).click();
  await modal.getByText("Interrupted sessions: 1 (no clean end). Saved files from an unfinished command count as checkpoint references.").waitFor({ timeout: 5000 });
  // With the ended worker included the count stays at one: only the Chief never ended.
  await modal.getByRole("checkbox").check();
  await modal.getByRole("button", { name: "Preview storage" }).click();
  await modal.getByText(/Recorded checks/).waitFor({ timeout: 5000 });
  expect(await modal.getByText(/Interrupted sessions: 1 /).count()).toBe(1);
  await modal.getByRole("button", { name: "Cancel" }).click();
  expect(inTrash("halted")).toBe(false);
  expect(existsSync(join(box.home, "sessions", "halted.jsonl"))).toBe(true);
}, 30000);

test("Chief deletion keeps workers by default and offers all nested workers across worktrees", async () => {
  for (const root of ["keep", "all"]) {
    seed(root, box.work);
    seed(root + "-child", join(box.work, "other"), childOf(root));
    seed(root + "-nested", box.work, childOf(root + "-child"));
  }
  await open();
  const choice = { target: { chief: "keep" }, ids: ["keep"], stop: [] };
  // A new nested worker changes the reviewed tree even when only the Chief would move.
  expect((await post("/api/session-trash", { ...choice, reviewed: ["keep", "keep-child"] })).status).toBe(409);
  const reviewed = ["keep", "keep-child", "keep-nested"];
  expect((await post("/api/session-trash", { ...choice, reviewed, ids: ["keep-child"] })).status).toBe(400);
  for (const id of reviewed) expect(inTrash(id)).toBe(false);
  for (const root of ["keep", "all"]) {
    const item = page.locator(`#sidebar [data-session="${root}"]`);
    await item.hover();
    await item.locator(".delete-session").click();
    const modal = page.getByRole("dialog", { name: "Delete session?" });
    const option = modal.getByRole("checkbox", { name: "Also delete 2 worker sessions" });
    expect(await option.isChecked()).toBe(false);
    if (root === "all") await option.check();
    await modal.getByRole("button", { name: "Delete", exact: true }).click();
    await item.waitFor({ state: "detached", timeout: 5000 });
    expect(inTrash(root)).toBe(true);
    expect(inTrash(root + "-child")).toBe(root === "all");
    expect(inTrash(root + "-nested")).toBe(root === "all");
  }
});

test("delete opens for the current idle session with an empty or image-only draft", async () => {
  await open();
  const id = await startByApi();
  const row = page.locator(`#sidebar [data-session="${id}"]`);
  await row.locator("a").click();
  await page.locator("#live").waitFor();
  const modal = page.getByRole("dialog", { name: "Delete session?" });
  for (const attached of [false, true]) {
    if (attached) {
      await page.locator("#composer input[type=file]").setInputFiles({ name: "draft.png", mimeType: "image/png", buffer: screenshot });
      await page.getByAltText("Screenshot preview").waitFor({ timeout: 5000 });
    }
    await row.hover();
    await row.locator(".delete-session").click();
    await modal.waitFor({ timeout: 3000 });
    expect(await modal.getByText(/Unsent drafts/).isVisible()).toBe(attached);
    await modal.getByRole("button", { name: "Cancel" }).click();
    await modal.waitFor({ state: "detached" });
    expect(await row.isVisible()).toBe(true);
    expect(inTrash(id)).toBe(false);
  }
  expect(await page.getByAltText("Screenshot preview").isVisible()).toBe(true);
}, 30_000);

test("folder removal includes hidden handoffs and nested workers, protects unrelated projects and requires fresh confirmation", async () => {
  const file = join(box.work, "keep.txt");
  writeFileSync(file, "keep");
  seed("old", box.work);
  seed("current", box.work, { sessionId: "old", autoContinueCount: 1 });
  seed("child", join(box.work, "tree"), childOf("old"));
  seed("nested", box.work, childOf("child"));
  seed("unrelated", join(box.work, "other"));
  seed("different-case", box.work.toUpperCase());
  await open();
  const folder = group(box.work);
  const button = folder.locator(".remove-folder");
  await folder.locator(".folder-head").hover();
  await button.click();
  const modal = page.getByRole("dialog", { name: "Remove folder?" });
  await modal.getByText(/4 sessions will move/).waitFor({ timeout: 4000 });
  await modal.getByRole("button", { name: "Cancel" }).click();
  expect(inTrash("old")).toBe(false);
  const id = await startByApi();
  const stale = await post("/api/session-trash", { target: { folder: box.work }, ids: ["old", "current", "nested", "child"], stop: [] });
  expect(stale.status).toBe(409);
  expect(inTrash("nested")).toBe(false);
  await folder.locator(".folder-head").hover();
  await button.click();
  await modal.getByRole("button", { name: "Stop and remove" }).click();
  await folder.waitFor({ state: "detached", timeout: 5000 });
  for (const name of ["old", "current", "child", "nested", id]) expect(inTrash(name)).toBe(true);
  expect(existsSync(file)).toBe(true);
  expect(inTrash("different-case")).toBe(false);
  await group(box.work.toUpperCase()).waitFor({ timeout: 3000 });
  expect(existsSync(join(box.home, "sessions", "unrelated.jsonl"))).toBe(true);
});

test("with many sessions only they scroll: the update banner, Settings and the version stay in view", async () => {
  await page.setViewportSize({ width: 1200, height: 480 });
  await open();
  await banner().getByText("Quartermaster 0.3.0 is ready").waitFor();
  for (let i = 0; i < 10; i++) await startByApi();

  // How much more each holds than it shows: the sessions overflow, the sidebar as a whole does not.
  const overflow = (selector: string) => page.locator(selector).evaluate((element: any) => element.scrollHeight - element.clientHeight);
  expect(await overflow("#sidebar .sidebar-sessions")).toBeGreaterThan(0);
  expect(await overflow("#sidebar")).toBeLessThanOrEqual(0);
  // Offscreen timestamps must not give the document a second scrollbar.
  expect(await overflow("html")).toBe(0);
  for (const locator of [banner(), page.getByRole("button", { name: "App menu" }), page.locator("#app-version")]) {
    const box = (await locator.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(480);
  }
}, 30_000);

test("a collapsed folder stays collapsed when a newer session moves its group to the top", async () => {
  const other = join(box.home, "..", "other-project");
  mkdirSync(other, { recursive: true });
  await open();
  // Sessions started in the same second list by their start to the millisecond, as the core lists them.
  await startByApi(box.work);
  await startByApi(other);
  // The newest session's folder is listed first.
  expect(await page.locator("#sidebar details.folder summary").first().getAttribute("title")).toBe(other);

  await group(box.work).locator("summary").click();
  expect(await group(box.work).locator(".folder").getAttribute("open")).toBeNull();
  await startByApi(box.work);
  for (let i = 0; i < 100 && (await page.locator("#sidebar details.folder summary").first().getAttribute("title")) !== box.work; i++) await Bun.sleep(50);
  expect(await page.locator("#sidebar details.folder summary").first().getAttribute("title")).toBe(box.work);
  expect(await group(box.work).locator(".folder").getAttribute("open")).toBeNull();
  expect(await group(other).locator(".folder").getAttribute("open")).not.toBeNull();
}, 30_000);

test("waiting to restart, the banner and its Cancel stay even when a later check cannot reach the new version's tarball", async () => {
  await open();
  await banner().getByText("Quartermaster 0.3.0 is ready").waitFor();
  const id = await startByApi();
  fake.script({ chunks: ["Slow ", "reply."], holdLast: true });
  await post(`/api/sessions/${id}/messages`, { text: "hi" });
  for (let i = 0; i < 100 && fake.requests.length === 0; i++) await Bun.sleep(50);

  await banner().getByRole("button", { name: "Restart to update" }).click();
  await banner().getByRole("button", { name: "Restart when it finishes" }).click();
  await banner().getByText("Restarting when the running session finishes.").waitFor();

  registry.platformTarballMissing = true;
  expect(await (await post("/api/update/check")).json()).toMatchObject({ available: false, applying: { state: "waiting" } });
  await Bun.sleep(300);
  await banner().getByRole("button", { name: "Cancel" }).click();
  expect(await Bun.file(join(launcher, "ran")).exists()).toBe(false);
}, 30_000);

/** Run a whole session with `qm run` and return its id. */
async function pastSession(): Promise<string> {
  const before = new Set(box.recordFiles());
  fake.script({ chunks: ["Hello."], usage: { input: 10, output: 2 } });
  const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], "hi\n", { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f) && f.endsWith(".jsonl"))!, ".jsonl");
}

test("an ended session is deleted from its item: Delete, then Delete? Yes; No keeps it; a live session stops and moves to Trash after confirmation", async () => {
  const kept = await pastSession();
  const shown = await pastSession();
  await open();
  const running = await startByApi();
  const item = (id: string) => page.locator(`#sidebar [data-session="${id}"]`);
  const record = (id: string) => join(box.home, "sessions", `${id}.jsonl`);
  const trashed = (id: string) => join(box.home, "trash", "sessions", `${id}.jsonl`);

  await item(running).hover();
  await item(running).locator(".delete-session").click();
  await page.getByRole("dialog", { name: "Delete session?" }).getByRole("button", { name: "Cancel" }).click();
  expect(existsSync(record(running))).toBe(true);

  // By keyboard: Right arrow from the item's link reaches Pin, Rename, then Delete; Delete? then No leaves the session.
  await item(kept).locator("a").focus();
  for (const action of ["Pin session", "Rename session"]) {
    await page.keyboard.press("ArrowRight");
    expect(await item(kept).locator(":focus").getAttribute("aria-label")).toContain(action);
  }
  await page.keyboard.press("ArrowRight");
  expect(await page.evaluate(`document.activeElement.getAttribute("aria-label")`)).toMatch(/^Delete session: /);
  expect(await page.evaluate(`getComputedStyle(document.activeElement).opacity`)).toBe("1");
  await page.keyboard.press("Enter");
  await item(kept).getByText("Delete?").waitFor();
  await item(kept).getByRole("button", { name: "No" }).click();
  await item(kept).getByRole("button", { name: /^Delete session: / }).waitFor();
  expect(existsSync(record(kept))).toBe(true);

  // Left goes back to the link, and Tab from there to the next session: one stop each.
  await item(kept).locator(".delete-session:focus").waitFor();
  for (let n = 0; n < 3; n++) await page.keyboard.press("ArrowLeft");
  await item(kept).locator("a:focus").waitFor();
  await page.keyboard.press("Shift+Tab");
  const before = await page.evaluate(`document.activeElement.closest("[data-session]")?.dataset.session`);
  expect(before).toBeDefined();
  expect(before).not.toBe(kept);
  expect(await page.evaluate(`document.activeElement.tagName`)).toBe("A");

  // The session open in the main pane, by hover: Yes moves its record to the trash and the sessions home shows.
  await item(shown).locator("a").click();
  await page.locator(`h2[data-conversation="${shown}"]`).waitFor();
  await item(shown).hover();
  await item(shown).getByRole("button", { name: /^Delete session: / }).click();
  await item(shown).getByRole("button", { name: "Yes" }).click();
  await item(shown).waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "Sessions", exact: true }).waitFor();
  expect(existsSync(record(shown))).toBe(false);
  expect(existsSync(trashed(shown))).toBe(true);
  expect(await item(kept).count()).toBe(1);
  expect(await item(running).count()).toBe(1);
  await item(running).locator("a").click();
  fake.script({ chunks: ["Busy", " done."], holdLast: true });
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Review this");
  await input.press("Enter");
  await page.locator("#live").getByText("Busy", { exact: true }).waitFor({ timeout: 5000 });
  await input.fill("unsent");
  await item(running).hover();
  await item(running).locator(".delete-session").click();
  const modal = page.getByRole("dialog", { name: "Delete session?" });
  await modal.getByText(/Unsent drafts/).waitFor({ timeout: 3000 });
  await modal.getByRole("button", { name: "Stop and delete" }).click();
  await item(running).waitFor({ state: "detached", timeout: 5500 });
  fake.release();
  expect(existsSync(trashed(running))).toBe(true);
  expect(existsSync(record(running))).toBe(false);
  expect(existsSync(record(kept))).toBe(true);
}, 30_000);

test("a session's row is titled by its first message, with its model and its start in local time; until then, by its model", async () => {
  const past = await pastSession();
  // A zone far from UTC, so a time shown in UTC would differ.
  await page.close();
  page = await browser.newPage({ timezoneId: "Pacific/Auckland" });
  await open();
  const item = (id: string) => page.locator(`#sidebar [data-session="${id}"]`);

  await item(past).locator(".title", { hasText: "hi" }).waitFor();
  expect((await item(past).boundingBox())!.height).toBeLessThanOrEqual(36);
  // Its time stands at the row's end: the actions hidden there keep no room.
  const [row, when] = [(await item(past).boundingBox())!, (await item(past).locator(".when").boundingBox())!];
  expect(row.x + row.width - when.x - when.width).toBeLessThan(12);
  expect(await page.locator("#sidebar .sidebar-footer a").count()).toBe(0);
  const gear = page.getByRole("button", { name: "App menu" });
  await gear.press("Enter");
  await page.locator("#app-menu").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#app-menu").waitFor({ state: "hidden" });
  expect(await item(past).textContent()).not.toContain("claude-sonnet-4-5");
  expect(await item(past).locator(".status").textContent()).toBe("ended");
  const started = ((await core!.json("/api/sessions")) as any).sessions.find((s: any) => s.id === past).started as string;
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone: "Pacific/Auckland", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(started));
  expect(await item(past).locator(".when .stamp-full").textContent()).toBe(local);
  // Nothing says UTC.
  expect(await page.locator("#sidebar").innerHTML()).not.toContain("UTC");

  // A new session is untitled until its first message, then by that message.
  const id = await startByApi();
  expect(await item(id).locator(".title").textContent()).toBe("Untitled");
  // While its first turn still runs, not once that has ended.
  fake.script({ chunks: ["Do", "ne."], holdLast: true });
  await post(`/api/sessions/${id}/messages`, { text: "tidy the readme\nand the changelog" });
  await item(id).locator(".title", { hasText: "tidy the readme" }).waitFor();
  expect(await item(id).getAttribute("class")).toContain("busy");
  fake.release();
  expect(await item(id).locator(".title").textContent()).toBe("tidy the readme");
}, 30_000);

test("history filter uses latest end, keeps pins and makes hidden records searchable without deleting them", async () => {
  const sessions = join(box.home, "sessions");
  const now = Date.now();
  for (const id of ["recent", "older", "favorite"]) {
    seed(id, box.work);
    const rows = [
      {type:"session_start", sessionId:id, cwd:box.work, model:"test"},
      {type:"user_message",message:{content:id}},
      {type:"session_end",reason:"user_exit"},
    ];
    writeFileSync(join(sessions, id + ".jsonl"), rows.map((e,seq) => JSON.stringify({ ...e, seq, time:new Date(now - (id === "recent" && seq === 2 ? 0 : 60) * 86400000).toISOString() })).join("\n") + "\n");
  }
  writeFileSync(join(box.home,"sidebar.json"), JSON.stringify({ archiveDays:30, sessions:{}, folders:{}, pins:["favorite"] }));
  await open();
  const row = (id:string) => page.locator('#sidebar li[data-session="' + id + '"]');
  await page.getByRole("button",{name:"1 older · View history"}).waitFor();
  expect(await row("older").count()).toBe(0);
  expect(await row("recent").count()).toBe(1);
  expect(await row("favorite").count()).toBeGreaterThan(0);
  await page.locator("#find-session").fill("older");
  await row("older").waitFor();
  expect(existsSync(join(sessions, "older.jsonl"))).toBe(true);
}, 30000);
