import { openSettingsPage } from "./settings-navigation.ts";
import { expectSettingsFit } from "./settings-viewport.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Settings' tabs of milestone five and the source labels (ticket 11), driven
 * in the installed Edge through Playwright against the real `qm serve`:
 * Extensions, Skills, MCP and Memory, each switch written to its file as a
 * hand edit would be (and worked from the keyboard); the Prompts tab's
 * `{{skills}}`, `{{memory}}` and catalogue parts; and the Exchange's and the
 * Inspector's labels for each source of a message.
 *
 * `bun run test:ui` runs these with the other page tests.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const FIXTURES = join(import.meta.dir, "fixtures");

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

beforeEach(() => {
  fake = startFakeProvider();
  box = sandbox();
});

afterEach(async () => {
  await page?.close();
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const userConfig = () => join(box.home, "config.json");
const projectConfig = () => join(box.work, ".quartermaster", "config.json");
const handEdit = (json: unknown) => JSON.stringify(json, null, 2) + "\n";
/** Wait until `path` holds `text`: a switch's write lands after its click. */
async function fileHolds(path: string, text: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (existsSync(path) && readFileSync(path, "utf8") === text) return;
    await Bun.sleep(50);
  }
  expect(existsSync(path) ? readFileSync(path, "utf8") : "(no file)").toBe(text);
}

/** Open Settings from the sidebar's footer, with the project folder chosen, on `section`. */
async function openSettings(section: string, env: Record<string, string> = {}): Promise<void> {
  core = await serve(box, env);
  page = await browser.newPage();
  await page.goto(core.open);
  await openSettingsPage(page, "Settings");
  await page.locator("h2", { hasText: "Settings" }).waitFor();
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByRole("button", { name: "Load", exact: true }).click();
  // Load checks the folder first (#109): pick a section once it is in effect.
  await page.locator(".settings-folder [role=status]", { hasText: "Project loaded" }).waitFor();
  await page.locator(".settings-sections").getByRole("button", { name: section, exact: true }).click();
}

test("Extensions: each with its source, tools and commands; the switches, worked from the keyboard, write extensions.off and tools.core", async () => {
  cpSync(join(FIXTURES, "extensions", "settings", "tally.ts"), join(box.home, "extensions", "tally.ts"));
  cpSync(join(FIXTURES, "extensions", "user", "greet.ts"), join(box.work, ".quartermaster", "extensions", "greet.ts"));
  await openSettings("Extensions");

  const tally = page.locator('#settings-extensions [data-extension="tally"]');
  await tally.waitFor();
  await expectSettingsFit(page);
  expect(await tally.locator(".source").first().textContent()).toBe("user");
  expect(await page.locator('#settings-extensions [data-extension="greet"]').getAttribute("class")).toContain("from-project");
  expect(await page.locator('#settings-extensions [data-extension="example"] .source').first().textContent()).toBe("built in");
  expect(await page.getByRole("switch", { name: "Extension example" }).getAttribute("aria-checked")).toBe("false");
  expect(await tally.locator('tr[data-tool="tally_count"] .sent').textContent()).toBe("behind the lookup (tally)");
  expect(await tally.locator('[data-command="tally"]').textContent()).toContain("/tally [name]");

  // Off from the keyboard: focus the switch, press Space. The user's file gets the list a hand edit would.
  const extensionSwitch = page.getByRole("switch", { name: "Extension tally" });
  expect(await extensionSwitch.getAttribute("aria-checked")).toBe("true");
  await extensionSwitch.focus();
  await page.keyboard.press("Space");
  await fileHolds(userConfig(), handEdit({ extensions: { off: ["example", "tally"] } }));
  await page.locator('[role="switch"][aria-label="Extension tally"][aria-checked="false"]').waitFor();

  // A tool sent in full, written to the project's file; Enter works as well as Space.
  await page.getByLabel("Switches write to").selectOption("project");
  const core_ = page.getByRole("switch", { name: "Send tally_count in full" });
  await core_.focus();
  await page.keyboard.press("Enter");
  await fileHolds(projectConfig(), handEdit({ tools: { core: ["tasks", "tally_count"] } }));
  await tally.locator('tr[data-tool="tally_count"] .sent', { hasText: "in full (core)" }).waitFor();
}, 30_000);

test("Skills: each with its source and use; the switch writes skills.off", async () => {
  cpSync(join(FIXTURES, "skills", "project-agents"), join(box.work, ".agents", "skills"), { recursive: true });
  cpSync(join(FIXTURES, "skills", "user-quartermaster"), join(box.home, "skills"), { recursive: true });
  await openSettings("Skills");

  const row = page.locator('#skills-table tr[data-skill="review"]');
  await row.waitFor();
  await expectSettingsFit(page);
  expect(await row.getAttribute("class")).toBe("from-project");
  expect(await row.locator(".source").textContent()).toBe("project");
  expect(await row.textContent()).toContain("Review a change for bugs");
  expect(await page.locator("#skills-table tbody tr .source", { hasText: "user" }).count()).toBeGreaterThan(0);

  const freshPath = join(box.home, "skills", "a-very-long-nested-directory-name-for-locally-installed-agent-skills", "fresh-skill", "SKILL.md");
  write(freshPath, "---\nname: fresh-skill\ndescription: Newly installed skill\n---\nInstructions.\n");
  await page.getByRole("button", { name: "Refresh skills" }).click();
  const fresh = page.locator('tr[data-skill="fresh-skill"]');
  await fresh.getByRole("button", { name: "Copy path for " + freshPath }).waitFor();
  expect(await fresh.locator(".file-path code").getAttribute("title")).toBe(freshPath);
  await expectSettingsFit(page);

  await page.getByRole("switch", { name: "Skill review" }).click();
  await fileHolds(userConfig(), handEdit({ skills: { off: ["review"] } }));
  await page.locator('[role="switch"][aria-label="Skill review"][aria-checked="false"]').waitFor();
  await page.locator('[data-list="skills.off"]').locator(".source", { hasText: "user" }).waitFor();
}, 30_000);

test("Skills: each shows manual, discoverable or always on; the always-on switch writes skills.alwaysOn, for your own skills only", async () => {
  cpSync(join(FIXTURES, "skills", "project-agents"), join(box.work, ".agents", "skills"), { recursive: true });
  cpSync(join(FIXTURES, "skills", "user-quartermaster"), join(box.home, "skills"), { recursive: true });
  write(join(box.home, "skills", "ponytail", "SKILL.md"), "---\nname: ponytail\ndescription: Summarise every answer\n---\nSummarise.\n");
  await openSettings("Skills");

  const ponytail = page.locator('#skills-table tr[data-skill="ponytail"]');
  await ponytail.waitFor();
  expect(await ponytail.locator(".skill-use").textContent()).toBe("Available to model");
  expect(await page.locator('tr[data-skill="commit"] .skill-use').textContent()).toBe("Command only");
  // A project skill, or a command-only one, cannot load automatically.
  expect(await page.getByRole("switch", { name: "Load skill review in every new session" }).count()).toBe(0);
  expect(await page.getByRole("switch", { name: "Load skill commit in every new session" }).count()).toBe(0);

  await page.getByRole("switch", { name: "Load skill ponytail in every new session" }).click();
  await fileHolds(userConfig(), handEdit({ skills: { alwaysOn: ["ponytail"] } }));
  await page.locator('[role="switch"][aria-label="Load skill ponytail in every new session"][aria-checked="true"]').waitFor();
  expect(await ponytail.locator(".skill-use").textContent()).toBe("Always on: loaded in new sessions");
  await page.locator('[data-list="skills.alwaysOn"]').locator(".source", { hasText: "user" }).waitFor();
  await expectSettingsFit(page);
}, 30_000);


test("Skills: toggling deep in the list keeps the switch in place", async () => {
  for (let i = 10; i < 40; i++) {
    write(join(box.home, "skills", `example-${i}`, "SKILL.md"), `---\nname: example-${i}\ndescription: Sample skill\n---\nInstructions.\n`);
  }
  await openSettings("Skills");
  const toggle = page.getByRole("switch", { name: "Skill example-30", exact: true });
  await toggle.evaluate(el => el.scrollIntoView({ block: "center" }));
  const top = () => toggle.evaluate(el => el.getBoundingClientRect().top);
  const before = await top();
  // The list line above gains a source badge; a taller line would push the switches down.
  const lineHeight = () => page.locator('[data-list="skills.off"]').evaluate(el => el.getBoundingClientRect().height);
  const lineBefore = await lineHeight();
  await toggle.click();
  await page.locator('[aria-label="Skill example-30"][aria-checked="false"]').waitFor();
  await page.locator('[data-list="skills.off"]').getByText("user", { exact: true }).waitFor();
  expect(await lineHeight()).toBe(lineBefore);
  expect(Math.round(await top())).toBe(Math.round(before));
  expect(await toggle.evaluate(el => el.ownerDocument.activeElement === el)).toBe(true);
  await page.keyboard.press("Space");
  await page.locator('[aria-label="Skill example-30"][aria-checked="true"]').waitFor();
  expect(Math.round(await top())).toBe(Math.round(before));
  expect(await toggle.evaluate(el => el.ownerDocument.activeElement === el)).toBe(true);
}, 15_000);

test("MCP: servers with their source and catalogue; Refresh builds a catalogue, a failing start says why; the switch writes mcp.off", async () => {
  const entry = { command: process.execPath, args: [join(FIXTURES, "mcp", "stdio-server.ts")] };
  write(join(box.home, "mcp.json"), JSON.stringify({ mcpServers: { fx: entry } }));
  write(join(box.work, ".quartermaster", "mcp.json"), JSON.stringify({ mcpServers: { nowhere: { command: join(box.work, "missing.exe") } } }));
  await openSettings("MCP");

  const fx = page.locator('#mcp-table tr[data-server="fx"]');
  await fx.waitFor();
  await expectSettingsFit(page);
  expect(await fx.locator(".catalogue").textContent()).toBe("none yet");
  expect(await page.locator('#mcp-table tr[data-server="nowhere"]').getAttribute("class")).toBe("from-project");

  await page.getByRole("button", { name: "Refresh fx" }).click();
  await fx.locator(".catalogue", { hasText: "2 tools, built just now" }).waitFor();
  expect(await fx.locator(".catalogue .ok").textContent()).toBe("refreshed");

  await page.getByRole("button", { name: "Refresh all" }).click();
  await page.locator('#mcp-table tr[data-server="nowhere"] [role="alert"]', { hasText: "nowhere" }).waitFor();

  await page.getByLabel("Switches write to").selectOption("project");
  await page.getByRole("switch", { name: "MCP server nowhere" }).click();
  await fileHolds(projectConfig(), handEdit({ mcp: { off: ["nowhere"] } }));
  await page.locator('[role="switch"][aria-label="MCP server nowhere"][aria-checked="false"]').waitFor();
}, 60_000);

test("Memory: listed by layer, searched, opened, edited, pinned, superseded and deleted to the bin folder", async () => {
  const userDir = join(box.home, "memory");
  cpSync(join(FIXTURES, "memory", "user"), userDir, { recursive: true });
  cpSync(join(FIXTURES, "memory", "project"), join(box.work, ".quartermaster", "memory"), { recursive: true });
  await openSettings("Memory");

  const id = "prefers-bun-for-scripts-and-tests-3f1a2b";
  const item = page.locator(`#settings-memory [data-memory="${id}"]`);
  await item.waitFor();
  await expectSettingsFit(page);
  expect(await page.locator("#settings-memory h3").allTextContents()).toEqual(["The project's", "Yours"]);
  expect(await item.locator(".source").allTextContents()).toEqual(["user"]);
  await page.locator("#settings-memory .notice", { hasText: "opinion-with-a-bad-type-999999.md" }).waitFor();

  // Search, as memory_search finds.
  await page.getByLabel("Search memory").fill("bun scripts");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("status").getByText("best", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Show all" }).click();

  // Open and edit: the file changes, and search finds the new word.
  await item.getByRole("button", { name: "Prefers Bun over Node for scripts and tests" }).click();
  await item.locator(".memory-text", { hasText: "bun test" }).waitFor();
  await item.getByRole("button", { name: "Edit" }).click();
  await item.getByLabel("Text").fill("Run scripts with bun; zanzibar.");
  await item.getByRole("button", { name: "Save" }).click();
  await item.locator(".memory-text", { hasText: "zanzibar" }).waitFor();
  expect(readFileSync(join(userDir, `${id}.md`), "utf8")).toContain("\n---\nRun scripts with bun; zanzibar.\n");
  await page.getByLabel("Search memory").fill("zanzibar");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("status").getByText("1 best match", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Show all" }).click();

  // Pin, then unpin.
  await item.getByRole("button", { name: "Pin" }).click();
  await item.locator(".source.pinned").waitFor();
  expect(readFileSync(join(userDir, `${id}.md`), "utf8")).toContain("pinned: true");
  await item.getByRole("button", { name: "Unpin" }).click();
  await item.locator(".source.pinned").waitFor({ state: "detached" });

  // Supersede: a new memory; the old one stays, marked.
  await item.getByRole("button", { name: "Supersede" }).click();
  await item.getByLabel("Description").fill("Prefers Bun for every script");
  await item.getByRole("button", { name: "Save as new memory" }).click();
  await item.getByText("(superseded by prefers-bun-for-every-script-", { exact: false }).waitFor();
  const successor = page.locator("#settings-memory [data-memory^='prefers-bun-for-every-script-']");
  await successor.waitFor();
  const newId = (await successor.getAttribute("data-memory"))!;

  // Delete: into memory/.deleted/, never removed.
  await successor.getByRole("button", { name: "Prefers Bun for every script" }).click();
  await successor.getByRole("button", { name: "Delete" }).click();
  await successor.waitFor({ state: "detached" });
  expect(existsSync(join(userDir, ".deleted", `${newId}.md`))).toBe(true);
  expect(existsSync(join(userDir, `${newId}.md`))).toBe(false);
}, 60_000);

test("the Prompts tab labels {{skills}}, {{memory}} and tool_search's catalogue with their sources", async () => {
  cpSync(join(FIXTURES, "extensions", "settings", "tally.ts"), join(box.home, "extensions", "tally.ts"));
  cpSync(join(FIXTURES, "skills", "project-agents"), join(box.work, ".agents", "skills"), { recursive: true });
  cpSync(join(FIXTURES, "memory", "user"), join(box.home, "memory"), { recursive: true });
  cpSync(join(FIXTURES, "memory", "project"), join(box.work, ".quartermaster", "memory"), { recursive: true });
  await openSettings("Prompts");

  const skill = page.locator('#preview-skills li[data-skill="review"]');
  await skill.waitFor();
  expect(await skill.locator(".source").textContent()).toBe("project");
  expect(await page.locator('#preview-memory li[data-memory="answers-in-british-english-b2e4f6"] .source.user').textContent()).toBe("user");
  expect(await page.locator('#preview-memory li[data-memory="prefers-bun-for-scripts-and-tests-3f1a2b"]').count()).toBe(0);
  expect(await page.locator("#preview-memory li .source.pinned").count()).toBeGreaterThan(0);
  // The layer and the badge are two words, not "projectpinned".
  expect(await page.locator("#preview-memory li:has(.source.pinned)").first().textContent()).toMatch(/ (user|project) pinned: text in full$/);
  const tally = page.locator('#preview-catalogue li[data-source="tally"]');
  expect(await tally.textContent()).toContain("2 tools: tally_count, tally_reset");
  expect(await tally.locator(".source").textContent()).toBe("extension");
  expect(await page.locator("#preview-catalogue-text").textContent()).toContain("tally");
}, 30_000);

test("the Exchange and the Inspector label each message's source: an extension, changed input with what was typed, a Handoff and the developer", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  // A session with the events fixture: its messages, and a typed message it changed.
  cpSync(join(FIXTURES, "extensions", "events"), join(box.work, ".quartermaster", "extensions"), { recursive: true });
  writeFileSync(join(box.work, "notes.txt"), "the notes\n");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_secret", name: "use_tool", input: { name: "secret", arguments: {} } } },
    { chunks: [], toolUse: { id: "toolu_shell", name: "shell", input: { command: "echo made > made.txt" } } },
    { chunks: [], toolUse: { id: "toolu_read", name: "read", input: { path: "notes.txt" } } },
    { chunks: ["Done."] },
    { chunks: ["Followed up."] },
    { chunks: ["Summary."] },
  );
  const before = new Set(box.recordFiles());
  expect((await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"], "please shout this\n", env)).code).toBe(0);
  const id = basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");

  core = await serve(box, env);
  page = await browser.newPage();
  await page.goto(core.open);
  await page.locator("#sessions").locator(`a[data-session-link="${id}"]`).click();
  await page.locator("#exchange").waitFor();
  const changed = page.locator('#exchange .item.user[data-source="developer"]', { hasText: "PLEASE SHOUT THIS" });
  expect(await changed.locator(".who").textContent()).toBe("you (changed by watcher)");
  expect(await changed.locator(".typed").textContent()).toBe("typed: please shout this");
  expect(await page.locator('#exchange .model-note[data-source="extension"] .who').first().textContent()).toBe("watcher (extension, next turn)");

  // The Inspector: the developer's own words are "you"; the changed part shows what was typed.
  // Older turns start folded; open them all.
  await page.locator(".archive-requests > summary").click();
  await page.locator("#requests details.turn").first().waitFor({ state: "attached" });
  await page.locator("#requests details.turn").evaluateAll((all: any[]) => all.forEach((turn) => (turn.open = true)));
  await page.locator("#requests tbody tr").first().getByRole("link").click();
  const userParts = page.locator("#parts tbody tr", { hasText: "user message" });
  await userParts.first().waitFor();
  expect(await userParts.nth(0).locator(".source").textContent()).toBe(" (watcher (extension, next turn))");
  expect(await userParts.nth(1).locator(".source").textContent()).toBe(" (you (changed by watcher))");
  await userParts.nth(1).getByRole("link").click();
  expect(await page.locator("#part .typed").textContent()).toBe("typed: please shout this");
  expect(await page.locator("#part pre").textContent()).toBe("PLEASE SHOUT THIS");
}, 60_000);

test("a session started from a Handoff labels its first message as the Handoff, and the drafting message as Quartermaster's", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  fake.script({ chunks: ["Found it."] }, { chunks: ["## Goal\nRename it."] }, { chunks: ["Renamed."] });
  const before = new Set(box.recordFiles());
  expect((await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "allow-edits"], "find it\n/handoff\ns\n\n\n\n\n", env)).code).toBe(0);
  const ids = box.recordFiles().filter((f) => !before.has(f)).map((f) => basename(f, ".jsonl"));
  const next = ids.find((id) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").includes('"started_from"'))!;
  const first = ids.find((id) => id !== next)!;

  core = await serve(box, env);
  page = await browser.newPage();
  await page.goto(core.open);
  await page.locator("#sessions").locator(`a[data-session-link="${next}"]`).click();
  await page.locator("#exchange").waitFor();
  const handoff = page.locator('#exchange .item.user[data-source="handoff"]');
  expect(await handoff.locator(".who").textContent()).toBe("Handoff");
  // Older turns start folded; open them all.
  await page.locator(".archive-requests > summary").click();
  await page.locator("#requests details.turn").first().waitFor({ state: "attached" });
  await page.locator("#requests details.turn").evaluateAll((all: any[]) => all.forEach((turn) => (turn.open = true)));
  await page.locator("#requests tbody tr").first().getByRole("link").click();
  await page.locator("#parts tbody tr", { hasText: "user message" }).locator(".source", { hasText: "Handoff (from session" }).waitFor();

  await page.goto("about:blank");
  await page.goto(core.open);
  // The first session is named in the second's "from" cell too: its own row is found by its own cell.
  await page.locator(`#sessions tbody tr:has(td:nth-child(2) .record-title [data-session-link="${first}"])`).locator(`a[data-session-link="${first}"]`).click();
  await page.locator("#exchange").waitFor();
  expect(await page.locator('#exchange .item.user[data-source="developer"] .who').first().textContent()).toBe("you");
  expect(await page.locator('#exchange .item.user[data-source="quartermaster"] .who').textContent()).toBe("Handoff requested by Quartermaster");
}, 60_000);
