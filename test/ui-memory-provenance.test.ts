import { openSettingsPage } from "./settings-navigation.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { sha256 } from "../src/requests.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The Memory view's provenance (milestone thirteen, tickets 01 and 02),
 * driven in the installed Edge through Playwright against the real
 * `qm serve`: each memory's columns (from, approved, verified, reached,
 * flags), the stale and conflict flags with their reasons, and Approve,
 * Verify and Retire writing the file. An outdated decision is traced to its
 * source session and corrected here.
 */

let browser: Browser;
let page: Page;
let box: Sandbox;
let core: Served | undefined;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(() => {
  box = sandbox();
});

afterEach(async () => {
  await page?.close();
  await core?.stop();
  core = undefined;
  box.cleanup();
});

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const projectFile = (id: string) => join(box.work, ".quartermaster", "memory", `${id}.md`);
/** A date `days` before today, `YYYY-MM-DD`: within a day of the core's own local day whatever this process's zone. */
const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const SOURCE = "20261201-101010-abcdef";

test("the Memory view's columns and flags; an outdated decision traced to its session, verified, approved and retired", async () => {
  // A session record in which one memory was recalled: the Reached column counts it.
  box.skipRebuildCheck("a hand-written record holding only a recall note");
  write(
    join(box.home, "sessions", `${SOURCE}.jsonl`),
    [
      { seq: 0, time: "2026-12-01T10:10:10.000Z", type: "session_start", sessionId: SOURCE, cwd: box.work, model: "m", provider: "p" },
      { seq: 1, time: "2026-12-01T10:11:00.000Z", type: "user_message", by: "memory", memories: [{ id: "widgets-build-111111", path: projectFile("widgets-build-111111"), hash: "x" }] },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n") + "\n",
  );
  write(join(box.work, "src", "w.ts"), "export const w = 1;\n");
  const fresh = daysAgo(1);
  // Approved and verified, about a file that has changed since: may be stale.
  write(
    projectFile("widgets-build-111111"),
    `---\ndescription: Widgets are built in src/w.ts\ntype: project\nsource: ["${SOURCE}"]\napproved: ${fresh}\nverified: ${fresh}\nfiles: {"src/w.ts": "sha256:old"}\n---\nBuild widgets in src/w.ts.\n`,
  );
  // Unapproved, created long ago: unapproved and may be stale.
  write(projectFile("old-habit-222222"), "---\ndescription: Widgets were tested by hand\ntype: project\ncreated: 2026-01-05\n---\nBy hand.\n");
  // In conflict with the first.
  write(
    projectFile("widgets-elsewhere-333333"),
    `---\ndescription: Widgets are built in lib/w.ts\ntype: project\nsource: ["${SOURCE}"]\napproved: ${fresh}\nverified: ${fresh}\nconflict: {"with": "widgets-build-111111", "session": "${SOURCE}", "why": "they name different files"}\n---\nlib/w.ts.\n`,
  );

  core = await serve(box);
  page = await browser.newPage();
  await page.goto(core.open);
  await openSettingsPage(page, "Settings");
  await page.locator("h2", { hasText: "Settings" }).waitFor();
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  // Load checks the folder first (#109): pick a section once it is in effect.
  await page.locator(".settings-folder [role=status]", { hasText: "Project loaded" }).waitFor();
  await page.locator(".settings-sections").getByRole("button", { name: "Memory", exact: true }).click();

  const row = (id: string) => page.locator(`#settings-memory [data-memory="${id}"]`);
  const col = (id: string, name: string) => row(id).locator(`.memory-provenance [data-col="${name}"] dd`);
  await row("widgets-build-111111").waitFor();

  // The columns: each with its heading.
  expect(await row("widgets-build-111111").locator(".memory-provenance dt").allTextContents()).toEqual(["From", "Approved", "Verified", "Reached", "Flags"]);
  expect(await col("widgets-build-111111", "source").textContent()).toMatch(/^work · /);
  expect(await col("widgets-build-111111", "approved").textContent()).toBe(fresh);
  expect(await col("widgets-build-111111", "verified").textContent()).toBe(fresh);
  expect(await col("widgets-build-111111", "used").textContent()).toBe("1 session");
  expect(await col("widgets-build-111111", "flags").locator(".memory-flag").allTextContents()).toEqual(["may be stale", "in conflict"]);

  expect(await col("old-habit-222222", "source").textContent()).toBe("by hand");
  expect(await col("old-habit-222222", "approved").textContent()).toBe("unapproved");
  expect(await col("old-habit-222222", "verified").textContent()).toBe("never");
  expect(await col("old-habit-222222", "used").textContent()).toBe("no session");
  expect(await col("old-habit-222222", "flags").locator(".memory-flag").allTextContents()).toEqual(["may be stale"]);

  expect(await col("widgets-elsewhere-333333", "flags").locator(".memory-flag").allTextContents()).toEqual(["in conflict"]);

  // The reasons, in the open memory; its source session is a link.
  const build = row("widgets-build-111111");
  await build.getByRole("button", { name: "Widgets are built in src/w.ts" }).click();
  await build.locator(".memory-why.stale", { hasText: "src/w.ts changed since it was verified" }).waitFor();
  await build.locator(".memory-why.conflict", { hasText: "widgets-elsewhere-333333 disagrees with it: they name different files" }).waitFor();
  await build.locator(".memory-uses", { hasText: "(recalled 2026-12-01)" }).waitFor();
  expect(await build.locator(".memory-provenance [data-col='source']").locator(`a[data-session-link="${SOURCE}"]`).count()).toBe(1);
  // In-page: the flags carry their reasons as a title too.
  const title = await page.evaluate(`document.querySelector('[data-memory="widgets-elsewhere-333333"] .memory-flag.conflict').title`);
  expect(title).toBe("disagrees with widgets-build-111111: they name different files");

  // Correct the decision: verify the memory that holds. Its file is hashed afresh; the other's conflict still names it.
  await build.getByRole("button", { name: "Verify" }).click();
  // Reloaded: the conflict flag is there again, without the stale one.
  await page.waitForFunction(`(() => { const flags = document.querySelector('[data-memory="widgets-build-111111"] [data-col="flags"] dd'); return flags && !flags.querySelector(".stale") && flags.querySelector(".conflict"); })()`);
  const verified = readFileSync(projectFile("widgets-build-111111"), "utf8");
  expect(verified).toContain(`"src/w.ts":"${sha256("export const w = 1;\n")}"`);
  expect(verified).toMatch(/^verified: \d{4}-\d{2}-\d{2}$/m);
  expect(await col("widgets-build-111111", "flags").locator(".memory-flag").allTextContents()).toEqual(["in conflict"]);
  // Retire the one that is wrong: it stays on disk, retired, and the conflict leaves the other.
  const elsewhere = row("widgets-elsewhere-333333");
  await elsewhere.getByRole("button", { name: "Widgets are built in lib/w.ts" }).click();
  await elsewhere.getByRole("button", { name: "Retire" }).click();
  await col("widgets-elsewhere-333333", "flags").locator(".memory-flag.retired").waitFor();
  await page.locator('[data-memory="widgets-build-111111"] [data-col="flags"] dd', { hasText: "none" }).waitFor();
  expect(readFileSync(projectFile("widgets-elsewhere-333333"), "utf8")).toContain("retired: true");
  expect(await col("widgets-build-111111", "flags").textContent()).toBe("none");

  // Approve the unapproved one.
  const habit = row("old-habit-222222");
  await habit.getByRole("button", { name: "Widgets were tested by hand" }).click();
  await habit.getByRole("button", { name: "Approve" }).click();
  await page.waitForFunction(`(() => { const cell = document.querySelector('[data-memory="old-habit-222222"] [data-col="approved"] dd'); return cell && /^\\d{4}-\\d{2}-\\d{2}$/.test(cell.textContent); })()`);
  expect(readFileSync(projectFile("old-habit-222222"), "utf8")).toMatch(/^approved: \d{4}-\d{2}-\d{2}$/m);
  // Approved today: its age is counted from the approval, so it is no longer stale.
  expect(await col("old-habit-222222", "flags").textContent()).toBe("none");
}, 60_000);

test("Memory Integrity requires local review of the displayed revision and allows explicit expiry", async () => {
  const id = "fact-222222";
  write(join(box.home, "config.json"), JSON.stringify({ memory: { integrity: true } }));
  write(projectFile(id), "---\ndescription: Widget policy\ntype: project\npinned: true\n---\nPrefer the checked implementation.\n");
  core = await serve(box);
  page = await browser.newPage();
  await page.goto(core.open);
  await openSettingsPage(page, "Settings");
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  // Load checks the folder first (#109): pick a section once it is in effect.
  await page.locator(".settings-folder [role=status]", { hasText: "Project loaded" }).waitFor();
  await page.locator(".settings-sections").getByRole("button", { name: "Memory", exact: true }).click();
  const row = page.locator('[data-memory="fact-222222"]');
  await row.getByText(/Automatic use withheld: .*needs local verification/).waitFor({ timeout: 15_000 });
  await row.getByRole("button", { name: "Widget policy" }).click();
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await row.getByLabel("Use through (optional)").fill("2099-12-31");
  await row.getByRole("button", { name: "Save", exact: true }).click();
  await row.getByText("(until 2099-12-31)").waitFor({ timeout: 15_000 });
  expect(readFileSync(projectFile(id), "utf8")).not.toMatch(/^(approved|verified):/m);
  await row.getByRole("button", { name: "Verify", exact: true }).click();
  await row.getByText("Eligible for automatic use").waitFor({ timeout: 15_000 });
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  await row.getByLabel("Use through (optional)").fill("2020-01-01");
  await row.getByRole("button", { name: "Save", exact: true }).click();
  await row.getByText(/Automatic use withheld: .*expired/).waitFor({ timeout: 15_000 });
  expect(readFileSync(projectFile(id), "utf8")).toContain("expires: 2020-01-01");
}, 60_000);
