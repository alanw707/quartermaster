import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The app's three panes (milestone four, ticket 08), driven in the installed
 * Edge through Playwright against the real `qm serve` with the fake
 * provider: the sessions sidebar and its live status, tabs whose streams
 * stay connected, Continue and the Handoff offered on ended sessions, the
 * drawer, and the new-session form's folder choices and defaults.
 *
 * `bun run test:ui` runs these with test/ui.test.ts.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;
/** Every API path the page asked for, in order. */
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

const post = (path: string, body: unknown = {}) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Start a session through the API, as another window of the app would. */
async function startByApi(permissionLevel = "ask"): Promise<string> {
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel });
  expect(response.status).toBe(201);
  return ((await response.json()) as any).id;
}

/** A session's entry in the sidebar. */
const item = (id: string) => page.locator(`#sidebar [data-session="${id}"]`);
/** A session's tab. */
const tab = (id: string) => page.locator(`#tabs [data-session="${id}"]`).getByRole("tab");

test("the sidebar groups sessions by folder and shows each one's status changing live, without polling", async () => {
  fake.script({ chunks: ["Hello."], usage: { input: 10, output: 2 } });
  const past = await session("hi\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  // The past session, under its folder.
  await item(past).locator(".status", { hasText: "ended (user_exit)" }).waitFor();
  const group = page.locator("#sidebar details.folder", { has: page.locator(`[data-session="${past}"]`) });
  expect(await group.locator("summary").getAttribute("title")).toBe(box.work);
  expect(await group.locator("summary").textContent()).toBe(basename(box.work));

  // A session started elsewhere appears; its status follows its turn and its permission prompt.
  const id = await startByApi();
  await item(id).locator(".status", { hasText: "idle" }).waitFor();
  expect(await group.locator("[data-session]").count()).toBe(2);
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "a.txt", content: "a\n" } } },
    { chunks: ["Written."] },
  );
  expect((await post(`/api/sessions/${id}/messages`, { text: "write it" })).status).toBe(202);
  await item(id).locator(".status", { hasText: "waiting for permission" }).waitFor();
  expect(await item(id).getAttribute("class")).toContain("waiting");
  expect((await post(`/api/sessions/${id}/permissions/toolu_w1`, { answer: "allow" })).status).toBe(200);
  await item(id).locator(".status", { hasText: "idle" }).waitFor();
  expect((await post(`/api/sessions/${id}/end`)).status).toBe(200);
  await item(id).locator(".status", { hasText: "ended (user_exit)" }).waitFor();

  // The list was read once, by the sessions view; the sidebar's changes came on one stream.
  expect(asked.filter((a) => a === "GET /api/sessions")).toHaveLength(1);
  expect(asked.filter((a) => a === "GET /api/sessions/events")).toHaveLength(1);

  // An ended session opens its past view from the sidebar.
  await item(id).getByRole("link").click();
  await page.locator("h2", { hasText: `Session ${id}` }).waitFor();
  expect(await page.locator("#exchange").textContent()).toContain("Written.");
}, 30_000);

test("two tabs stream at once; a tab switched back to shows what arrived meanwhile, on the stream it never closed", async () => {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const a = await startByApi("allow-edits");
  const b = await startByApi("allow-edits");
  fake.script({ chunks: ["Alpha is ", "done."], holdLast: true, usage: { input: 100, output: 10 } }, { chunks: ["Beta replied."], usage: { input: 100, output: 10 } });

  // Both open as tabs from the sidebar.
  await item(a).locator(".status", { hasText: "idle" }).waitFor();
  await item(a).getByRole("link").click();
  await tab(a).waitFor();
  await page.getByLabel("Message").fill("go alpha");
  await page.getByRole("button", { name: "Send" }).click();
  await page.locator("#live").getByText("Alpha is").waitFor();

  await item(b).getByRole("link").click();
  await tab(b).waitFor();
  expect(await page.locator("h2").textContent()).toBe(`Session ${b}`);
  await page.getByLabel("Message").fill("go beta");
  await page.getByRole("button", { name: "Send" }).click();
  await page.locator("#live").getByText("Beta replied.").waitFor();
  // Alpha's reply is still streaming, its last piece held.
  expect(await item(a).locator(".status").textContent()).toBe("running");

  // Alpha finishes while its tab is hidden.
  fake.release();
  await item(a).locator(".status", { hasText: "idle" }).waitFor();
  await tab(a).click();
  const live = page.locator("#live");
  await live.getByText("Alpha is done.").waitFor();
  // A line only the stream carries (the record's usage item reads differently): the stream heard it while hidden.
  // Attached: a finished turn folds its usage line under "Worked for" (ADR-0017).
  await live.getByText("turn 1 cost: $0.000450 (anthropic, USD)").waitFor({ state: "attached" });
  expect(await live.textContent()).toContain("go alpha");

  // Each tab's stream was opened once; switching opened nothing.
  expect(asked.filter((x) => x === `GET /api/sessions/${a}/events`)).toHaveLength(1);
  expect(asked.filter((x) => x === `GET /api/sessions/${b}/events`)).toHaveLength(1);
  expect(await page.locator("#tabs [role=tab]").count()).toBe(2);

  // Closing the shown tab shows the one beside it; the closed session keeps running in the core.
  await page.getByRole("button", { name: `Close tab ${a}` }).click();
  await page.locator("h2", { hasText: `Session ${b}` }).waitFor();
  expect(await page.locator("#tabs [role=tab]").count()).toBe(1);
  expect(await item(a).locator(".status").textContent()).toBe("idle");
}, 30_000);

test("an ended session offers Continue; continued, it takes messages in its tab, in the same record", async () => {
  fake.script({ chunks: ["First reply."], usage: { input: 100, output: 10 } });
  const id = await session("first\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  await item(id).getByRole("link").click();
  await page.locator("#exchange").getByText("First reply.").waitFor();
  await page.getByRole("button", { name: "Continue" }).click();

  // Its tab opens, live: the exchange so far, the break marked, and the composer.
  await tab(id).waitFor();
  const live = page.locator("#live");
  await live.getByText("First reply.").waitFor();
  expect(await live.textContent()).toContain("continued");
  await item(id).locator(".status", { hasText: "idle" }).waitFor();

  fake.script({ chunks: ["Second reply."], usage: { input: 200, output: 10 } });
  await page.getByLabel("Message").fill("second");
  await page.getByRole("button", { name: "Send" }).click();
  await live.getByText("Second reply.").waitFor();
  expect(box.recordFiles()).toHaveLength(1);
  expect(readFileSync(box.recordFiles()[0]!, "utf8")).toContain('"session_resumed"');

  // Ended again in its tab, it offers Continue there, and continues in the same tab.
  await page.getByRole("button", { name: "End session" }).click();
  // The live line, not the first ending's, which the history shows above it.
  // Attached: the live session-end line folds into the finished turn (ADR-0017).
  await live.locator(".item.meta pre", { hasText: "session ended (user_exit)" }).waitFor();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Message").waitFor();
  expect(await page.locator("#tabs [role=tab]").count()).toBe(1);
}, 30_000);

const HANDOFF = ["## Goal\nRename the widget.", "## Next steps\nRename it."].join("\n\n");

test("a session that ended in a Handoff offers its Handoff, not Continue", async () => {
  fake.script(
    { chunks: ["Found it."], usage: { input: 1000, output: 100 } },
    { chunks: [HANDOFF], usage: { input: 1200, output: 300 } },
  );
  const id = await session("find the widget\n/handoff\nq\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  await item(id).locator(".status", { hasText: "ended (handoff), Handoff not started" }).waitFor();
  await item(id).getByRole("link").click();
  await page.getByLabel("Handoff text").waitFor();
  expect(await page.getByText("This session ended in a Handoff").count()).toBe(1);
  expect(await page.getByRole("button", { name: "Continue" }).count()).toBe(0);
  expect(await page.getByRole("button", { name: "Start new session" }).count()).toBe(1);

  // The core refuses to continue it too, naming its Handoff.
  const refused = await post(`/api/sessions/${id}/continue`);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ reason: "handoff", handoff: { sessionId: id, startedSessionId: null } });
}, 30_000);

test("the drawer's tabs show the current session's cost, context, requests and Handoff", async () => {
  await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
  fake.script(
    { chunks: ["Reading."], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } }, usage: { input: 1000, output: 20 } },
    { chunks: ["Read it."], usage: { input: 1100, output: 10, cacheRead: 900 } },
  );
  const id = await session("read the notes\n");
  core = await serve(box);
  await page.goto(core.open);

  // With no session shown, the drawer says what it is for.
  await page.getByRole("button", { name: "Details" }).click();
  const drawer = page.locator("#drawer");
  await drawer.getByText("Open a session").waitFor();

  await item(id).getByRole("link").click();
  await drawer.locator("#drawer-cost tbody tr", { hasText: "total" }).waitFor();
  expect(await drawer.locator("#drawer-cost tbody tr").count()).toBe(2);

  await drawer.getByRole("tab", { name: "Context" }).click();
  await drawer.locator("#context-turns tbody tr").first().waitFor();
  expect(await drawer.locator("#context-turns").textContent()).toContain("tool results");
  expect(await drawer.getByText("Back to the session").count()).toBe(0);

  await drawer.getByRole("tab", { name: "Inspector" }).click();
  await drawer.locator("#requests tbody tr").nth(1).waitFor();
  await drawer.locator("#requests tbody tr").nth(1).getByRole("link").click();
  await drawer.locator("#parts tbody tr").first().waitFor();
  expect(await drawer.locator("#parts").textContent()).toContain("tool_result");
  await drawer.getByRole("link", { name: "All requests" }).click();
  await drawer.locator("#requests").waitFor();

  await drawer.getByRole("tab", { name: "Handoff" }).click();
  await drawer.getByText("No Handoff in this session yet.").waitFor();

  // Toggled away, and the middle pane is untouched.
  await page.getByRole("button", { name: "Details" }).click();
  expect(await page.locator("#drawer").count()).toBe(0);
  expect(await page.locator("#exchange").textContent()).toContain("Read it.");
}, 30_000);

test("the new-session form preselects the settings' provider and model, lists recent folders, and takes a folder from the system dialog", async () => {
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ provider: "anthropic", model: "claude-haiku-4-5" }));
  const other = join(box.work, "other");
  mkdirSync(join(other, ".quartermaster"), { recursive: true });
  writeFileSync(join(other, ".quartermaster", "config.json"), JSON.stringify({ model: "claude-3-haiku-20240307" }));
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await startByApi();
  // The desktop app's dialog, as the Tauri shell exposes it to the page: it answers with the other folder.
  await page.addInitScript((folder: string) => {
    (globalThis as any).__dialogCalls = [];
    (globalThis as any).__TAURI_INTERNALS__ = {
      invoke: async (command: string, args: unknown) => {
        (globalThis as any).__dialogCalls.push({ command, args });
        return folder;
      },
    };
  }, other);
  await page.goto(core.open);

  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder").waitFor();
  expect(await page.getByLabel("Provider").inputValue()).toBe("anthropic");
  expect(await page.getByLabel("Model").inputValue()).toBe("claude-haiku-4-5");

  // The folder sessions last started in, a click away.
  const recent = page.getByRole("group", { name: "Recent folders" });
  await recent.getByRole("button", { name: box.work, exact: true }).click();
  expect(await page.getByLabel("Project folder").inputValue()).toBe(box.work);

  // The system dialog: its folder fills the field, and that project's model is preselected.
  await page.getByRole("button", { name: "Choose folder…" }).click();
  await page.getByLabel("Model").and(page.locator(":has(option[value='claude-3-haiku-20240307']:checked)")).waitFor();
  expect(await page.getByLabel("Project folder").inputValue()).toBe(other);
  const calls = await page.evaluate(() => (globalThis as any).__dialogCalls);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ command: "plugin:dialog|open", args: { options: { directory: true, multiple: false } } });

  // A model picked by hand stays put when another folder is picked.
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  await recent.getByRole("button", { name: box.work, exact: true }).click();
  expect(await page.getByLabel("Model").inputValue()).toBe("claude-sonnet-4-5");

  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Message").waitFor();
  expect(await page.locator(".facts").textContent()).toContain(`anthropic, claude-sonnet-4-5 in ${box.work}`);
}, 30_000);

test("in a plain browser the folder is typed: no dialog button is offered", async () => {
  core = await serve(box);
  await page.goto(core.open);
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder").waitFor();
  expect(await page.getByRole("button", { name: "Choose folder…" }).count()).toBe(0);
  // No session has run yet, so there are no recent folders either.
  expect(await page.getByRole("group", { name: "Recent folders" }).count()).toBe(0);
}, 30_000);

test("a session's header shows its project files and its permission level; yolo is offered, said loudly, and runs unasked", async () => {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ model: "claude-sonnet-4-5" }));
  writeFileSync(join(box.work, ".quartermaster", "APPEND_SYSTEM.md"), "Project note.");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_y1", name: "shell", input: { command: "Write-Output 'unasked'" } } },
    { chunks: ["Ran it unasked."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);

  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder").waitFor();
  await page.getByLabel("Provider").selectOption("anthropic");
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  await page.getByLabel("Project folder").fill(box.work);
  // Yolo is offered, never preselected.
  expect(await page.getByLabel("Permissions").inputValue()).toBe("ask");
  await page.getByLabel("Permissions").selectOption("yolo");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Message").waitFor();

  expect(await page.locator("#permission-level").textContent()).toBe("permission level yolo: every write, edit and command runs without asking.");
  expect(await page.locator("#permission-level").getAttribute("class")).toContain("yolo");
  expect(await page.locator("#project-files").textContent()).toBe("project files applied: .quartermaster/config.json, .quartermaster/APPEND_SYSTEM.md");

  await page.getByLabel("Message").fill("run it");
  await page.getByLabel("Message").press("Enter");
  const live = page.locator("#live");
  await live.getByText("Ran it unasked.").waitFor();
  expect(await live.locator(".card[data-tool='shell'] pre.output").textContent()).toBe("unasked");
  expect(await page.getByRole("button", { name: "Allow", exact: true }).count()).toBe(0);
  const record = readFileSync(box.recordFiles().at(-1)!, "utf8");
  expect(record).toContain('"permissionLevel":"yolo"');
  expect(record).toContain('"how":"yolo"');

  // The past view of the ended session says the same; an "ask" session says its level plainly, and a folder with no project files lists none.
  await page.getByRole("button", { name: "End session", exact: true }).click();
  // Attached: the live session-end line folds into the finished turn (ADR-0017).
  await live.getByText("session ended").first().waitFor();
  const yolo = basename(box.recordFiles().at(-1)!, ".jsonl");
  const asked = await startByApiIn(join(box.work, "plain"));
  await page.goto(core.open);
  await item(yolo).getByRole("link").click();
  await page.getByRole("heading", { name: `Session ${yolo}` }).waitFor();
  expect(await page.locator("#permission-level").textContent()).toContain("permission level yolo");
  expect(await page.locator("#project-files").textContent()).toContain(".quartermaster/APPEND_SYSTEM.md");
  await item(asked).getByRole("link").click();
  await page.getByLabel("Message").waitFor();
  expect(await page.locator("#permission-level").textContent()).toBe("permission level ask");
  expect(await page.locator("#project-files").count()).toBe(0);
}, 60_000);

/** Start an "ask" session in a new empty folder through the API. */
async function startByApiIn(folder: string): Promise<string> {
  mkdirSync(folder, { recursive: true });
  const response = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: folder, permissionLevel: "ask" });
  expect(response.status).toBe(201);
  return ((await response.json()) as any).id;
}

test("a session's header lists the extensions it loaded (milestone five, ticket 01)", async () => {
  const folder = join(box.work, "extended");
  mkdirSync(join(folder, ".quartermaster", "extensions"), { recursive: true });
  writeFileSync(
    join(folder, ".quartermaster", "extensions", "noter.ts"),
    'export default (qm: any) => qm.registerCommand("note", { description: "A note", run: () => "noted" });\n',
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const id = await startByApiIn(folder);
  await page.goto(core.open);
  await item(id).getByRole("link").click();
  await page.getByLabel("Message").waitFor();
  expect(await page.locator("#extensions").textContent()).toBe("extensions: retro (builtin), tasks (builtin), noter (project)");
  expect(await page.locator("#project-files").textContent()).toContain(".quartermaster/extensions/noter.ts");
}, 30_000);
