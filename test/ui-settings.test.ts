import { openSettingsPage } from "./settings-navigation.ts";
import { expectSettingsFit } from "./settings-viewport.ts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeCopilot, type FakeCopilot } from "./fake-copilot.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

// Edge against the real qm serve, with isolated settings files.

const KEY = "sk-ant-test-0000-not-a-real-key";

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;
let copilot: FakeCopilot | undefined;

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
  await copilot?.stop();
  copilot = undefined;
  await fake.stop();
  box.cleanup();
});

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const userConfig = () => join(box.home, "config.json");
const projectConfig = () => join(box.work, ".quartermaster", "config.json");

/** Open the page, then Settings from the sidebar's footer, on `section`, with the project folder chosen. */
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
  await page.locator(".settings-sections").getByRole("button", { name: section }).click();
}

const row = (key: string) => page.locator(`#settings-table tr[data-key="${key}"]`);

test("context savings uses two switches, preserves advanced choices and keeps handoff independent", async () => {
  write(userConfig(), JSON.stringify({ contextPolicy: "balanced", tools: { interface: "compact" },
    masking: { keep: 7 }, handoff: { autoContinue: true } }));
  await openSettings("General");
  const flags = page.getByRole("region", { name: "Context preferences" });
  const main = flags.getByRole("switch", { name: "Context savings" });
  const deep = flags.getByRole("switch", { name: "Deep context compression" });
  const saved = () => JSON.parse(readFileSync(userConfig(), "utf8"));
  const toggle = async (target: typeof main) => {
    await Promise.all([page.waitForResponse(r => r.url().includes("/api/config") && r.request().method() === "POST"), target.click()]);
    await flags.locator('button.switch:not(:disabled)').first().waitFor();
  };
  expect(await main.getAttribute("aria-checked")).toBe("true");
  expect(await deep.isVisible()).toBe(false);
  await flags.locator("summary").click();
  expect(await deep.getAttribute("aria-checked")).toBe("false");
  await toggle(deep);
  expect(saved().history.summarise).toBe(true);
  await toggle(main);
  expect(saved().contextPolicy).toBe("full");
  expect(await deep.isDisabled()).toBe(true);
  expect(saved().history.summarise).toBe(true);
  await toggle(main);
  expect(saved().contextPolicy).toBe("maximum");
  expect(await deep.getAttribute("aria-checked")).toBe("true");
  expect(saved().tools.interface).toBe("compact");
  expect(saved().masking.keep).toBe(7);
  expect(saved().handoff.autoContinue).toBe(true);
  await page.getByLabel("Show settings").selectOption("All");
  for (const key of ["contextPolicy", "history.summarise", "masking.on", "summarisers", "tools.result_search", "tools.interface"]) {
    expect(await row(key).count()).toBe(0);
  }
  await page.getByRole("searchbox", { name: "Search settings" }).fill("deep context");
  await deep.waitFor();
  await flags.getByRole("checkbox").check();
  await toggle(deep);
  expect(JSON.parse(readFileSync(projectConfig(), "utf8")).history.summarise).toBe(false);
  expect(saved().history.summarise).toBe(true);
}, 30000);

test("changing a setting writes its file and shows its new source", async () => {
  write(userConfig(), JSON.stringify({ zebra: "kept" }));
  await openSettings("General");
  expect(await page.locator("#settings-table tr[data-key]:visible").count()).toBeLessThanOrEqual(8);
  await page.getByLabel("Show settings").selectOption("All");
  expect(await row("handoff.autoContinue").locator(".source").textContent()).toBe("default");

  // Yours: the user's file, its other keys kept.
  const automatic = row("handoff.autoContinue").getByRole("switch", { name: "Continue automatically" });
  await automatic.click();
  await row("handoff.autoContinue").locator(".source", { hasText: "user" }).waitFor();
  expect(await automatic.getAttribute("aria-checked")).toBe("false");
  expect(JSON.parse(readFileSync(userConfig(), "utf8"))).toEqual({ zebra: "kept", handoff: { autoContinue: false } });

  // The project's: the project file is made, and the value is marked as the project's.
  await row("handoff.autoContinueLimit").getByLabel("Automatic handoff limit", { exact: true }).fill("7");
  await row("handoff.autoContinueLimit").getByLabel("Where Automatic handoff limit is saved").selectOption("project");
  await row("handoff.autoContinueLimit").getByRole("button", { name: "Set" }).click();
  await row("handoff.autoContinueLimit").locator(".source.project").waitFor();
  expect(readFileSync(projectConfig(), "utf8")).toBe('{\n  "handoff": {\n    "autoContinueLimit": 7\n  }\n}\n');

  // A wrong value is refused with the reason, and the file is unchanged.
  await row("handoff.autoContinueLimit").getByLabel("Automatic handoff limit", { exact: true }).fill("0");
  await row("handoff.autoContinueLimit").getByRole("button", { name: "Set" }).click();
  await row("handoff.autoContinueLimit").getByRole("alert").getByText("is not a whole number above zero").waitFor();
  expect(JSON.parse(readFileSync(projectConfig(), "utf8"))).toEqual({ handoff: { autoContinueLimit: 7 } });

  // Cleared, it falls back to the default.
  await row("handoff.autoContinue").getByRole("button", { name: "Clear yours" }).click();
  await row("handoff.autoContinue").locator(".source", { hasText: "default" }).waitFor();
  expect(JSON.parse(readFileSync(userConfig(), "utf8"))).toEqual({ zebra: "kept" });

  // A hand edit shows when the screen is next loaded.
  write(userConfig(), JSON.stringify({ shell: "powershell" }));
  await openSettingsPage(page, "Settings");
  await page.getByLabel("Show settings").selectOption("Custom");
  await row("shell").locator(".source", { hasText: "user" }).waitFor();
}, 30_000);

test("a choice saves as it is made, the last of several quick ones wins, and a refused one goes back", async () => {
  await openSettings("General");
  const thinking = row("thinking");
  const select = thinking.getByLabel("Thinking level", { exact: true });
  let sent = 0;
  await page.route("**/api/config", async route => { if (route.request().method() === "POST") { sent++; await Bun.sleep(300); } await route.continue(); });
  for (const level of ["low", "medium", "high"]) await select.selectOption(JSON.stringify(level));
  await thinking.getByText("Saved", { exact: true }).waitFor();
  await thinking.locator(".source.user").waitFor();
  for (let i = 0; i < 100 && JSON.parse(readFileSync(userConfig(), "utf8")).thinking !== "high"; i++) await Bun.sleep(50);
  expect(JSON.parse(readFileSync(userConfig(), "utf8"))).toEqual({ thinking: "high" });
  expect(await select.inputValue()).toBe('"high"');
  // The first and the last: the one between was replaced before it was sent.
  expect(sent).toBe(2);
  await page.unroute("**/api/config");

  await page.route("**/api/config", route => route.request().method() === "POST" ? route.fulfill({ status: 503, json: { error: "Could not write the file" } }) : route.continue());
  await select.selectOption('"low"');
  await thinking.getByRole("alert").getByText("Could not write the file").waitFor();
  expect(await select.inputValue()).toBe('"high"');
}, 30_000);

test("values, prompts and rules from the project are marked as the project's", async () => {
  write(projectConfig(), JSON.stringify({ tools: { ls: false }, masking: { keep: 8 } }));
  write(join(box.work, ".quartermaster", "prompts", "tools", "read.md"), "Read it.");
  write(join(box.work, ".quartermaster", "permissions.json"), JSON.stringify({ rules: [{ tool: "edit" }] }));
  write(join(box.home, "permissions.json"), JSON.stringify({ rules: [{ tool: "write" }] }));
  await openSettings("General");

  await page.getByLabel("Show settings").selectOption("Tools");
  await page.locator(".config-paths summary").click();
  await page.locator(".context-overrides .source.project").waitFor();
  expect(await page.locator(".context-overrides").innerText()).toContain("masking.keep · 8");
  expect(await row("masking.keep").count()).toBe(0);
  await row("tools.ls").locator(".source.project", { hasText: "project" }).waitFor();
  expect(await row("tools.ls").getAttribute("class")).toBe("from-project");
  expect(await row("tools.read").getAttribute("class")).toBeNull();
  expect(await page.locator("#settings-table tr.from-project").count()).toBe(1);

  await page.locator(".settings-sections").getByRole("button", { name: "Prompts" }).click();
  const read = page.locator('.tool-preview[data-tool="read"]');
  await read.locator(".source.project").waitFor();
  await expectSettingsFit(page);
  expect(await read.locator("code").textContent()).toBe(join(box.work, ".quartermaster", "prompts", "tools", "read.md"));
  expect(await page.locator('#prompt-files tr[data-prompt="tools/read.md"]').getAttribute("class")).toBe("from-project");
  expect(await page.locator('.tool-preview[data-tool="write"] .source').textContent()).toBe("built in");

  await page.locator(".settings-sections").getByRole("button", { name: "Permissions" }).click();
  await page.locator("#permission-rules").waitFor();
  await expectSettingsFit(page);
  expect(await page.locator('#permission-rules tr[data-tool="edit"]').getAttribute("class")).toBe("from-project");
  expect(await page.locator('#permission-rules tr[data-tool="edit"] .source').textContent()).toBe("project");
  expect(await page.locator('#permission-rules tr[data-tool="write"] .source').textContent()).toBe("user");
}, 30_000);

test("the prompt preview matches the first request of a session then started in that folder", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  write(join(box.work, "AGENTS.md"), "Say which tests you ran.");
  write(join(box.work, ".quartermaster", "APPEND_SYSTEM.md"), "Project rule: {{shell}} only.");
  write(projectConfig(), JSON.stringify({ tools: { grep: false } }));
  await openSettings("Prompts", { QM_ANTHROPIC_BASE_URL: fake.url });

  const shownPrompt = await page.locator("#preview-system").textContent();
  const shownTools = await page.locator(".tool-definition").allTextContents();
  expect(shownPrompt).toContain("Project rule: PowerShell only.");
  // The parts are each labelled with their source.
  await page.locator(".prompt-parts li", { hasText: "APPEND_SYSTEM.md" }).locator(".source.project").waitFor();
  await page.locator(".prompt-parts li.from-project", { hasText: join(box.work, "AGENTS.md") }).waitFor();

  // A session started in the folder, by the API, as the new-session form would.
  fake.script({ chunks: ["Hi."] });
  const post = (path: string, body: unknown) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const { id } = (await started.json()) as any;
  expect((await post(`/api/sessions/${id}/messages`, { text: "hello" })).status).toBe(202);
  for (let i = 0; i < 200 && fake.requests.length === 0; i++) await Bun.sleep(25);
  const body = fake.requests[0]!.json;

  expect(body.system.map((block: any) => block.text).join("")).toBe(shownPrompt!);
  const tools = shownTools.map((text) => JSON.parse(text));
  expect(tools.map((t) => t.name)).toEqual(["read", "write", "edit", "shell", "find", "ls", "job", "tasks", "web_search", "delegate", "stage_done"]);
  expect(body.tools.map((t: any) => t.description)).toEqual(tools.map((t) => t.description));
  const start = box.records()[0]!.find((e) => e.type === "session_start") as any;
  expect(start.systemPrompt).toBe(shownPrompt!);
  expect(JSON.stringify(start.tools)).toBe(JSON.stringify(tools));
}, 30_000);

test("removing a rule takes it out of its file and off the list", async () => {
  const projectRules = join(box.work, ".quartermaster", "permissions.json");
  write(projectRules, JSON.stringify({ rules: [{ tool: "shell", prefix: "bun test" }, { tool: "edit" }] }));
  write(join(box.home, "permissions.json"), JSON.stringify({ rules: [{ tool: "write" }] }));
  await openSettings("Permissions");

  await page.locator("#permission-rules tbody tr").nth(2).waitFor();
  await page.getByRole("button", { name: "Remove project rule shell bun test" }).click();
  await page.locator('#permission-rules tr[data-tool="shell"]').waitFor({ state: "detached" });
  expect(await page.locator("#permission-rules tbody tr").count()).toBe(2);
  expect(JSON.parse(readFileSync(projectRules, "utf8"))).toEqual({ rules: [{ tool: "edit" }] });

  await page.getByRole("button", { name: "Remove user rule write" }).click();
  await page.locator('#permission-rules tr[data-tool="write"]').waitFor({ state: "detached" });
  expect(JSON.parse(readFileSync(join(box.home, "permissions.json"), "utf8"))).toEqual({ rules: [] });
}, 30_000);

test("the network log lists a login's calls, newest first", async () => {
  copilot = startFakeCopilot();
  expect((await box.run(["login", "copilot"], "", copilot.env)).code).toBe(0);
  const logged = readFileSync(join(box.home, "network.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  expect(logged.length).toBeGreaterThan(1);
  await openSettings("Network");

  const rows = page.locator("#network-log tbody tr");
  await rows.first().waitFor();
  await expectSettingsFit(page);
  expect(await rows.count()).toBe(logged.length);
  // Newest first: the last call logged is the first row.
  const ids = await rows.evaluateAll((trs) => trs.map((tr) => Number(tr.getAttribute("data-id"))));
  expect(ids).toEqual(logged.map((_, i) => i).reverse());
  const features = await page.locator("#network-log tbody tr td:nth-child(3)").allTextContents();
  expect(features).toEqual(logged.map((entry) => entry.feature).reverse());
  expect(features).toContain("login");
  expect(await rows.first().locator("td.call").textContent()).toBe(`${logged.at(-1).method} ${logged.at(-1).url}`);
  // No secret the fake issued is on the page.
  const text = (await page.locator("#settings-network").textContent())!;
  for (const secret of [copilot.githubToken, copilot.deviceCode, ...copilot.copilotTokens]) expect(text).not.toContain(secret);
}, 30_000);

test("Default model follows the provider and saves the selected ID", async () => {
  await box.run(["login", "anthropic"], KEY + "\n");
  write(userConfig(), JSON.stringify({ model: "retired" }));
  await openSettings("General");
  const model = row("model").getByRole("combobox", { name: "Default model", exact: true });
  expect(await model.isDisabled()).toBe(true);
  const id = "claude-sonnet-4-5";
  const load = async () => {
    await row("provider").locator(".change-value").selectOption({ label: "anthropic" });
    await row("model").locator(".change-value:enabled").focus();
    await model.locator(`option[value="${id}"]`).waitFor({ state: "attached" });
  };
  await load();
  expect(await model.inputValue()).toBe("retired");
  await model.selectOption(id);
  await row("model").getByText("Saved", { exact: true }).waitFor();
  expect(JSON.parse(readFileSync(userConfig(), "utf8")).model).toBe(id);
  await row("provider").locator(".change-value").selectOption({ label: "none" });
  await row("model").locator("select.change-value:disabled").waitFor();
  expect(await model.inputValue()).toBe(id);
  await row("provider").locator(".change-layer").selectOption("project");
  await load();
  await model.selectOption("");
  await row("model").locator(".source.project").waitFor();
  expect(JSON.parse(readFileSync(projectConfig(), "utf8")).model).toBeNull();
  expect(JSON.parse(readFileSync(userConfig(), "utf8")).model).toBe(id);
}, 30000);

test("General fits narrow and wide panes, keeps edits through search and shows the next graphics mode", async () => {
  write(projectConfig(), JSON.stringify({ tools: { ls: false }, desktop: { graphics: "system" } }));
  await openSettings("General", { QM_APP_PID: String(process.pid), QM_WINDOW_GRAPHICS: "smooth" });
  await page.getByLabel("Show settings").selectOption("Tools");
  await row("tools.ls").locator(".source.project").waitFor();
  const search = page.getByRole("searchbox", { name: "Search settings" });
  await page.getByText("Configuration files", { exact: true }).click();
  const paths = await page.locator(".file-path").all();
  expect(paths.length).toBeGreaterThanOrEqual(2);
  for (const file of paths) {
    const path = await file.locator("code").textContent();
    expect(await file.getByRole("button", { name: "Copy path" }).getAttribute("aria-label")).toBe(`Copy path for ${path}`);
  }
  await page.getByLabel("Show settings").selectOption("Everyday");
  const graphics = row("desktop.graphics");
  const select = graphics.getByLabel("Reply rendering", { exact: true });
  expect(await select.inputValue()).toBe('"smooth"');
  expect(await graphics.locator(".change-layer").count()).toBe(0);
  expect(await row("models.auto").locator(".change-layer").count()).toBe(0);
  await expectSettingsFit(page);
  await page.setViewportSize({ width: 360, height: 820 });
  const folder = row("projectFolder").getByLabel("Default project folder", { exact: true });
  await folder.fill("an unsaved draft");
  await search.fill("something-not-here");
  await page.getByText("No matching settings.", { exact: false }).waitFor();
  await search.fill("smooth stream");
  expect(await page.locator("#settings-table tr[data-key]:visible").count()).toBe(1);
  await select.selectOption({ label: "System default" });
  await graphics.getByText(/Close and reopen Quartermaster/).waitFor();
  expect(JSON.parse(readFileSync(userConfig(), "utf8"))).toEqual({ desktop: { graphics: "system" } });
  await graphics.getByRole("button", { name: "Clear yours" }).click();
  await graphics.locator(".source.default").waitFor();
  expect(await select.inputValue()).toBe('"smooth"');
  expect(await graphics.getByText(/Close and reopen Quartermaster/).count()).toBe(0);
  await search.press("Escape");
  await folder.waitFor();
  expect(await folder.inputValue()).toBe("an unsaved draft");
  await page.getByLabel("Show settings").selectOption("Defaults");
  const collapse = row("desktop.autoCollapseOutput");
  const choice = collapse.getByRole("switch", { name: "Keep command output closed" });
  expect(await choice.getAttribute("aria-checked")).toBe("true");
  await choice.click();
  await collapse.locator(".source.user").waitFor({ timeout: 3000 });
  expect(JSON.parse(readFileSync(userConfig(), "utf8")).desktop.autoCollapseOutput).toBe(false);
}, 30_000);
