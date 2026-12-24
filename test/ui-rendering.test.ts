import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { screenshot } from "./chat-image-fixture.ts";
import { openTurns, sandbox, serve, type Sandbox, type Served, setPermissionLevel } from "./harness.ts";

/**
 * Ticket 09: how the conversation renders. Replies as markdown with
 * highlighted code (and never as HTML), tool calls as cards with diffs, the
 * shell's command and exit code, and permission prompts as diffs. Driven in
 * the installed Edge through Playwright against the real `qm serve`, as
 * ui.test.ts is.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;
/**
 * The page's on-demand chunks it fetched, by path. The code app.js shares with its
 * on-demand views is a chunk the page imports as it loads (`main-*`, src/serve/bundle-ui.ts): not counted.
 */
let chunks: string[];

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
  chunks = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/chunks/") && !path.startsWith("/chunks/main-")) chunks.push(path);
  });
});

afterEach(async () => {
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

/** Run a past session over `qm run` and return its id. */
async function session(input: string, extra: string[] = []): Promise<string> {
  const before = new Set(box.recordFiles());
  const result = await box.run([...SONNET, ...extra], input, { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(result.code).toBe(0);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

/** Open a past session's view. */
async function openPast(id: string): Promise<void> {
  core = await serve(box);
  await page.goto(core.open);
  await page.locator(`#sessions tbody tr:has(td:nth-child(2) [data-session-link="${id}"])`).locator(`a[data-session-link="${id}"]`).click();
  await page.locator("#exchange").waitFor();
}

/** Start a session from the new-session form at `permissions` and send it one message. */
async function liveSession(message: string, permissions: "ask" | "allow-edits"): Promise<void> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  setPermissionLevel(box, permissions);
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Provider").selectOption("anthropic");
  await page.getByLabel("Model").locator("option[value='claude-sonnet-4-5']").waitFor({ state: "attached" });
  await page.getByLabel("Model").selectOption("claude-sonnet-4-5");
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByLabel("Message").fill(message);
  await page.getByRole("button", { name: "Send" }).click();
}

const MARKDOWN = [
  "## Plan",
  "",
  "Rename **the widget** in `src/widget.ts`:",
  "",
  "- find it",
  "- rename it",
  "",
  "```ts",
  "const widget: number = 1; // the old name",
  "```",
  "",
  "And never this: <script>window.pwned = 'script'</script>",
  "",
  '<img src="x" onerror="window.pwned = \'img\'">',
  "",
  "[a bad link](javascript:window.pwned='link') and ![an image](http://127.0.0.1:9/x.png)",
].join("\n");

test("a reply renders as markdown with its code highlighted, loading only its language, and never as HTML", async () => {
  fake.script({ chunks: [MARKDOWN] }, { chunks: ["Plain text, no code."] });
  const id = await session("plan it\nand again\n");
  await openPast(id);

  const reply = page.locator("#exchange .reply .markdown").first();
  await reply.locator("h2", { hasText: "Plan" }).waitFor();
  expect(await reply.locator("strong").textContent()).toBe("the widget");
  expect(await reply.locator("li").allTextContents()).toEqual(["find it", "rename it"]);
  expect(await reply.locator("p code").first().textContent()).toBe("src/widget.ts");
  // The code block is highlighted once its language has arrived.
  const code = reply.locator("pre code");
  await code.locator(".hljs-keyword", { hasText: "const" }).waitFor();
  expect(await code.locator(".hljs-comment").textContent()).toBe("// the old name");

  // The HTML is text: no element made, nothing run, the tags shown as written.
  expect(await page.locator("#exchange script, #exchange img").count()).toBe(0);
  expect(await page.evaluate("window.pwned")).toBeUndefined();
  expect(await reply.textContent()).toContain("<script>window.pwned = 'script'</script>");
  expect(await reply.textContent()).toContain('<img src="x" onerror="window.pwned = \'img\'">');
  // A javascript: link is not made a link. An image is not fetched: it shows as a link to it, opening outside the page.
  expect(await reply.textContent()).toContain("[a bad link](javascript:window.pwned='link')");
  const links = reply.locator("a");
  expect(await links.count()).toBe(1);
  expect(await links.getAttribute("href")).toBe("http://127.0.0.1:9/x.png");
  expect(await links.getAttribute("target")).toBe("_blank");
  expect(await links.textContent()).toBe("an image");

  // Only the one language used was fetched, once; the second reply has no code and fetched nothing.
  expect(chunks).toHaveLength(1);
  expect(chunks[0]).toMatch(/^\/chunks\/typescript-[^/]+\.js$/);
  expect(await page.locator("#exchange .reply .markdown").nth(1).textContent()).toBe("Plain text, no code.\n");
}, 30_000);

test("an older SKILL.md read renders as a skill invocation, not as a raw file read", async () => {
  const skillDir = join(box.agents, "skills", "git-context-check");
  mkdirSync(skillDir, { recursive: true });
  const path = join(skillDir, "SKILL.md");
  writeFileSync(path, "---\nname: git-context-check\ndescription: Verify git context\n---\nInstructions\n");
  fake.script(
    { chunks: ["Checking the worktree."], toolUse: { id: "skill-old", name: "read", input: { path } } },
    { chunks: ["Done."] },
  );
  const id = await session("check it\n");
  const record = box.recordFiles().find(file => basename(file, ".jsonl") === id)!;
  const rows = readFileSync(record, "utf8").trim().split("\n").map(row => JSON.parse(row));
  const call = rows.find(row => row.type === "tool_call" && row.toolCallId === "skill-old");
  delete call.skillName;
  writeFileSync(record, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  await openPast(id);

  const work = page.locator("#exchange details.worked");
  await work.locator(":scope > summary").click();
  const card = work.locator(".card[data-tool='read']");
  expect(await card.locator("summary .tool-name").textContent()).toBe("Used skill");
  expect(await card.locator("summary .subject").textContent()).toBe("git-context-check");
  expect(await card.locator(".tool-name").evaluate(el => el.ownerDocument.defaultView!.getComputedStyle(el).color !== el.ownerDocument.defaultView!.getComputedStyle(el.parentElement!).color)).toBe(true);
  expect(await card.textContent()).not.toContain(path);
}, 30_000);

test("a finished turn's line counts the calls that failed, not a search that found nothing", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_f1", name: "read", input: { path: "missing.txt" } } },
    { chunks: [], toolUse: { id: "toolu_f2", name: "grep", input: { pattern: "nowhere-to-be-found" } } },
    { chunks: ["It is not there."] },
  );
  await openPast(await session("read the missing file\n"));
  expect(await page.locator("#exchange details.worked > summary").textContent()).toMatch(/^Worked(?: for \d+s)? · 2 tool calls · 1 failed$/);
}, 30_000);

test("a finished turn folds its work into one 'Worked for' line between the message and the last reply; thinking shows timed (ADR-0017)", async () => {
  writeFileSync(join(box.work, "notes.txt"), "first\nsecond\n");
  fake.script(
    { thinking: ["The notes are ", "in notes.txt."], chunks: ["Reading."], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } } },
    { chunks: ["Read them."] },
  );
  const id = await session("read the notes\n");
  await openPast(id);

  const turn = page.locator("#exchange section.turn");
  expect(await turn.count()).toBe(1);
  // At a glance: the message, one line for the work, and the last reply.
  const message = turn.locator(".item.user pre");
  expect(await message.isVisible()).toBe(true);
  expect(await message.textContent()).toBe("read the notes");
  const worked = turn.locator("details.worked");
  expect(await worked.locator("> summary").textContent()).toMatch(/^Worked for \d+s · 1 thought · 1 tool call$/);
  const last = turn.locator(".reply", { hasText: "Read them." });
  expect(await last.isVisible()).toBe(true);
  // The tool card, the reply before the last and the thinking are folded inside it.
  const card = worked.locator(".card[data-tool='read']");
  expect(await card.count()).toBe(1);
  expect(await card.isVisible()).toBe(false);
  expect(await worked.locator(".reply", { hasText: "Reading." }).isVisible()).toBe(false);
  expect(await turn.locator(".reply", { hasText: "Reading." }).count()).toBe(1);

  // Opened from its line, the work shows.
  await worked.locator("> summary").click();
  // With times on, the gutter line beside it stays upright: only the fold arrow turns.
  expect(await worked.locator("> summary").evaluate(el => {
    const root = el.ownerDocument.documentElement;
    root.dataset.times = "";
    const turned = el.ownerDocument.defaultView!.getComputedStyle(el, "::before").transform;
    delete root.dataset.times;
    return turned;
  })).toBe("none");
  expect(await card.isVisible()).toBe(true);
  expect(await card.locator(".subject").textContent()).toBe("notes.txt");
  const thinking = worked.locator("details.thinking");
  // Its line says what it was about: the summary's first line.
  expect(await thinking.locator("summary").textContent()).toBe("The notes are in notes.txt.");
  // The thinking opens to its summary.
  const thought = thinking.locator(".markdown");
  expect(await thought.isVisible()).toBe(false);
  await thinking.locator("summary").click();
  expect(await thought.isVisible()).toBe(true);
  expect((await thought.textContent())!.trim()).toBe("The notes are in notes.txt.");
  const hierarchy = await page.evaluate(() => {
    const browser = globalThis as any;
    const thought = browser.document.querySelector("details.thinking")!;
    const body = thought.querySelector(".markdown")!;
    const tool = browser.document.querySelector(".worked-items .tool-name")!;
    const reply = browser.document.querySelector(".turn .reply .markdown")!;
    return {
      thoughtSize: parseFloat(browser.getComputedStyle(thought).fontSize),
      replySize: parseFloat(browser.getComputedStyle(reply).fontSize),
      thoughtStyle: browser.getComputedStyle(body).fontStyle,
      toolWeight: browser.getComputedStyle(tool).fontWeight,
    };
  });
  expect(hierarchy.thoughtStyle).toBe("italic");
  expect(hierarchy.thoughtSize).toBeLessThan(hierarchy.replySize);
  expect(Number(hierarchy.toolWeight)).toBeLessThanOrEqual(500);
}, 30_000);

test("a streamed reply in a live session renders as markdown too", async () => {
  fake.script({ chunks: ["Here is **bold** and ", "a list:\n\n- one\n- two\n"] });
  await liveSession("say it", "ask");
  const reply = page.locator("#live .reply .markdown").last();
  await reply.locator("li", { hasText: "two" }).waitFor();
  expect(await reply.locator("strong").textContent()).toBe("bold");
  // No code, no language fetched.
  expect(chunks).toEqual([]);
}, 30_000);

test("edit and write cards are one line, opened with a click to show the file's line diff and the full output", async () => {
  writeFileSync(join(box.work, "widget.ts"), "export const widget = 1;\nexport const other = 2;\n");
  writeFileSync(join(box.work, "notes.txt"), "alpha\nbeta\ngamma\n");
  fake.script(
    // Read first: the stale-file guard (milestone eight) refuses a change to a file the session never read.
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "widget.ts" } } },
    { chunks: [], toolUse: { id: "toolu_r2", name: "read", input: { path: "notes.txt" } } },
    {
      chunks: [],
      toolUse: {
        id: "toolu_e1",
        name: "edit",
        input: { path: "widget.ts", oldText: "export const widget = 1;\n", newText: "export const gadget = 1;\nexport const extra = 3;\n" },
      },
    },
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "notes.txt", content: "alpha\nBETA\ngamma\n" } } },
    { chunks: [], toolUse: { id: "toolu_w2", name: "write", input: { path: "fresh.txt", content: "one\ntwo\n" } } },
    { chunks: ["Done."] },
  );
  const id = await session("change them\n", ["--permissions", "allow-edits"]);
  await openPast(id);

  const edit = page.locator("#exchange .card[data-tool='edit']");
  expect(await edit.locator("summary").first().textContent()).toContain("widget.ts");
  expect(await edit.locator(".status").textContent()).toBe("+2 -1");
  expect(await edit.locator(".tool-name").textContent()).toBe("Edited");
  // Closed, a card has only its line in the page (milestone six); Ctrl+O shows every card's details.
  expect(await edit.locator("table.diff").count()).toBe(0);
  await page.keyboard.press("Control+o");
  expect(await edit.locator("tr.del").allTextContents()).toEqual(["-export const widget = 1;"]);
  expect(await edit.locator("tr.add").allTextContents()).toEqual(["+export const gadget = 1;", "+export const extra = 3;"]);

  // A write over an existing file: diffed against what it held before, line numbers on both sides.
  const over = page.locator("#exchange .card[data-tool='write']", { hasText: "notes.txt" });
  expect(await over.locator(".status").textContent()).toBe("+1 -1");
  expect(await over.locator("tr.del td.code").allTextContents()).toEqual(["beta"]);
  expect(await over.locator("tr.add td.code").allTextContents()).toEqual(["BETA"]);
  expect(await over.locator("tr.same td.code").allTextContents()).toEqual(["alpha", "gamma"]);
  expect(await over.locator("tr.add td.ln").allTextContents()).toEqual(["", "2"]);

  // A new file: every line added.
  const fresh = page.locator("#exchange .card[data-tool='write']", { hasText: "fresh.txt" });
  expect(await fresh.locator("tr.add td.code").allTextContents()).toEqual(["one", "two"]);
  expect(await fresh.locator("tr.del, tr.same").count()).toBe(0);

  // The card is one line (milestone six); a click opens it (the turn's work opened first: ADR-0017).
  await page.keyboard.press("Control+o");
  await openTurns(page);
  expect(await edit.locator("summary").first().isVisible()).toBe(true);
  expect(await edit.locator("table.diff").isVisible()).toBe(false);
  await edit.locator("summary").first().click();
  await edit.locator("table.diff").waitFor();

  // The full output: folded, then shown with a click.
  const output = edit.locator(".result pre");
  expect(await output.isVisible()).toBe(false);
  await edit.locator(".result summary").click();
  expect(await output.isVisible()).toBe(true);
  expect(await output.textContent()).toBe("Edited widget.ts: replaced 25 characters with 49.");

  // A card folds away again.
  await edit.locator("summary").first().click();
  expect(await edit.locator("table.diff").isVisible()).toBe(false);
}, 30_000);

test("a shell card shows the command, its exit code and its output; read and unknown tools get their own cards", async () => {
  writeFileSync(join(box.work, "notes.txt"), "first\nsecond\n");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_s1", name: "shell", input: { command: "Write-Output 'hello from the shell'; exit 3" } } },
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } } },
    { chunks: [], toolUse: { id: "toolu_g1", name: "grep", input: { pattern: "sec.nd", glob: "*.txt" } } },
    { chunks: [], toolUse: { id: "toolu_x1", name: "frobnicate", input: { level: 3, targets: ["a", "b"] } } },
    { chunks: ["Ran it."] },
  );
  await liveSession("run it", "allow-edits");

  const live = page.locator("#live");
  // Commands are asked about even with edits allowed: the prompt shows the whole command.
  await live.getByText("Permission needed to run a command:").waitFor();
  expect(await live.locator(".prompt").textContent()).toContain("Write-Output 'hello from the shell'; exit 3");
  await page.getByRole("button", { name: "Allow", exact: true }).click();

  const shell = live.locator(".card[data-tool='shell']");
  // Attached, not visible: the turn may finish and fold its cards (ADR-0017) before this wait.
  await shell.locator(".status", { hasText: "exit 3" }).waitFor({ state: "attached" });
  // The line says what the call did, in a word, and names the statement that does the work; the whole command is on hover.
  expect(await shell.locator("summary .tool-name").textContent()).toBe("Ran");
  expect(await shell.locator("summary .subject").textContent()).toBe("Write-Output 'hello from the shell'");
  expect(await shell.locator("summary .subject").getAttribute("title")).toBe("Write-Output 'hello from the shell'; exit 3");
  // A non-zero exit marks the card; like every card, it starts closed, with only its line in the page.
  expect(await shell.getAttribute("class")).toContain("failed");
  expect(await shell.locator("> details").getAttribute("open")).toBeNull();
  expect(await shell.locator("pre.command").count()).toBe(0);
  // Ctrl+O shows every card's details (milestone six), and hides them again.
  await page.keyboard.press("Control+o");
  expect(await shell.locator("pre.command").textContent()).toBe("Write-Output 'hello from the shell'; exit 3");
  expect(await shell.locator("pre.output").textContent()).toBe("hello from the shell");
  expect(await shell.locator(".result pre").textContent()).toStartWith("Exit code: 3\n");
  await page.keyboard.press("Control+o");
  await shell.locator("pre.command").waitFor({ state: "detached" });

  await live.getByText("Ran it.").waitFor();
  // The read and the search after it fold into one Explored row (milestone six), opened to see each call.
  const explored = live.locator(".card.explored");
  expect(await explored.locator(".subject").textContent()).toBe("notes.txt, /sec.nd/ in *.txt");
  await openTurns(page);
  await explored.locator("summary").first().click();
  const read = live.locator(".card[data-tool='read']");
  expect(await read.locator(".tool-name").textContent()).toBe("Read");
  expect(await read.locator(".subject").textContent()).toBe("notes.txt");
  // A call that went well stays one line.
  expect(await read.locator("> details").getAttribute("open")).toBeNull();
  expect(await read.locator(".status").textContent()).toBe("2 lines");
  // grep (ticket 03): what it looked for, and its matches in the full output.
  const grep = live.locator(".card[data-tool='grep']");
  expect(await grep.locator(".tool-name").textContent()).toBe("Searched");
  expect(await grep.locator(".subject").textContent()).toBe("/sec.nd/ in *.txt");
  expect(await grep.getAttribute("class")).not.toContain("failed");
  await grep.locator("summary").click();
  expect(await grep.locator(".result pre").textContent()).toContain("second");
  // Read-only calls are decided without asking (ticket 04); the log shows no line for that.
  expect(await live.textContent()).not.toContain("by read_only");
  // A tool Quartermaster does not know: its arguments as formatted JSON.
  const unknown = live.locator(".card[data-tool='frobnicate']");
  await unknown.locator("summary").click();
  expect(JSON.parse((await unknown.locator("pre.arguments").textContent())!)).toEqual({ level: 3, targets: ["a", "b"] });
  expect(await unknown.locator("pre.arguments").textContent()).toContain('\n  "level": 3');
}, 60_000);

test("a continued session's exchange marks the break where it was continued", async () => {
  fake.script({ chunks: ["Before the break."] }, { chunks: ["After the break."] });
  const id = await session("first\n");
  const continued = await box.run(["run", "--continue", id], "second\n", { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(continued.code).toBe(0);
  await openPast(id);

  const marker = page.locator("#exchange").getByRole("separator", { name: "continued" });
  await marker.waitFor();
  // The session's end and the marker sit between turns; each turn's items sit in its section (ADR-0017).
  const items = await page.locator("#exchange > .item, #exchange > .turn .item").allTextContents();
  const at = items.indexOf("Session ended by user · continued");
  expect(at).toBeGreaterThan(0);
  expect(items.slice(at).join("\n")).toContain("After the break.");
  expect(items.slice(0, at).join("\n")).not.toContain("After the break.");
}, 30_000);

test("a permission prompt shows a write's and an edit's diff, still shown when the session is opened again", async () => {
  writeFileSync(join(box.work, "notes.txt"), "alpha\nbeta\ngamma\n");
  fake.script(
    // Read first: the stale-file guard (milestone eight) refuses a change to a file the session never read.
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } } },
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "notes.txt", content: "alpha\nBETA\ngamma\n" } } },
    { chunks: [], toolUse: { id: "toolu_e1", name: "edit", input: { path: "notes.txt", oldText: "gamma\n", newText: "delta\n" } } },
    { chunks: ["Both done."] },
  );
  await liveSession("change the notes", "ask");

  const live = page.locator("#live");
  const prompt = live.locator(".prompt[data-tool='write']");
  await prompt.getByText("Permission needed to write notes.txt (17 characters):").waitFor();
  // The change, not the whole text: the line removed and the line added.
  expect(await prompt.locator("tr.del td.code").allTextContents()).toEqual(["beta"]);
  expect(await prompt.locator("tr.add td.code").allTextContents()).toEqual(["BETA"]);
  expect(await prompt.textContent()).not.toContain("| alpha");

  // Opened again while it waits: the prompt comes back from the stream's opening, diff and all.
  await page.locator("#home").click();
  await page.locator("#sessions tbody tr", { hasText: "waiting for permission" }).getByRole("link").first().click();
  const again = page.locator("#live .prompt[data-tool='write']");
  await again.locator("tr.add td.code", { hasText: "BETA" }).waitFor();
  await page.getByRole("button", { name: "Allow", exact: true }).click();

  const edit = page.locator("#live .prompt[data-tool='edit']");
  await edit.getByText("Permission needed to edit notes.txt, replacing:").waitFor();
  expect(await edit.locator("tr.del td.code").allTextContents()).toEqual(["gamma"]);
  expect(await edit.locator("tr.add td.code").allTextContents()).toEqual(["delta"]);
  await page.getByRole("button", { name: "Allow", exact: true }).click();

  await page.locator("#live").getByText("Both done.").waitFor();
  expect(readFileSync(join(box.work, "notes.txt"), "utf8")).toBe("alpha\nBETA\ndelta\n");
  // Answered, the prompts keep their diffs and lose their buttons (the finished turn opened to look).
  await page.locator("#live details.worked").waitFor({ state: "attached" });
  await openTurns(page);
  expect(await page.getByRole("button", { name: "Allow", exact: true }).count()).toBe(0);
  expect(await page.locator("#live .prompt table.diff").count()).toBe(2);
}, 60_000);

test("holding Enter to focus a permission prompt cannot approve a write", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_hold", name: "write", input: { path: "review.txt", content: "unreviewed" } } },
    { chunks: ["Finished."] },
  );
  await liveSession("propose a write", "ask");
  const allow = page.getByRole("button", { name: "Allow", exact: true });
  await allow.waitFor();
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill("unsent draft");
  await page.keyboard.down("Enter");
  try {
    expect(await allow.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
    await page.keyboard.down("Enter"); // key repeat while Allow has focus
  } finally {
    await page.keyboard.up("Enter");
  }
  await page.keyboard.press("Escape");
  await page.getByText("Finished.", { exact: true }).waitFor();
  expect(await Bun.file(join(box.work, "review.txt")).exists()).toBe(false);
  expect(await message.inputValue()).toBe("unsent draft");
});

test("reviewing a permission request keeps the draft and attachment; its arrival leaves the reader in place", async () => {
  writeFileSync(join(box.work, "same.txt"), "a\nb\n");
  fake.script(
    // Read first: the stale-file guard (milestone eight) refuses a change to a file the session never read.
    { chunks: ["Earlier context.\n\n".repeat(80)] },
    { chunks: [], toolUse: { id: "toolu_r1", name: "read", input: { path: "same.txt" } } },
    { chunks: [], toolUse: { id: "toolu_same", name: "write", input: { path: "same.txt", content: "a\nb\n" } } },
    { chunks: [], toolUse: { id: "toolu_sh", name: "shell", input: { command: "Write-Output 'no'" } } },
    { chunks: ["Done."] },
  );
  await liveSession("give me context", "ask");
  const live = page.locator("#live");
  const focused = () => page.evaluate(`document.activeElement?.textContent ?? ""`);

  const message = page.getByRole("textbox", { name: "Message" });
  await live.getByText("Earlier context.", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Send", exact: true }).waitFor();
  await live.hover();
  await page.mouse.wheel(0, -10000);
  await page.getByRole("button", { name: "Jump to latest" }).waitFor();
  await message.focus();
  const top = await live.evaluate(el => el.scrollTop);
  const id = await page.locator("#sidebar [data-session]").getAttribute("data-session");
  expect((await core!.api(`/api/sessions/${id}/messages`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "write it again" }),
  })).status).toBe(202);
  const write = live.locator(".prompt[data-tool='write']");
  await write.getByText("No change: the file already has this content.").waitFor();
  expect(await write.locator("table.diff").count()).toBe(0);
  expect(await message.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
  expect(await live.evaluate(el => el.scrollTop)).toBe(top);
  expect(await write.getByRole("button", { name: "Always allow write in this project" }).count()).toBe(1);

  await message.fill("unsent draft");
  await page.locator('#composer input[type="file"]').setInputFiles({ name: "draft.png", mimeType: "image/png", buffer: screenshot });
  const preview = page.getByRole("img", { name: "Screenshot preview" });
  await preview.waitFor();
  const attached = await preview.getAttribute("src");
  const review = page.getByRole("button", { name: "Review request", exact: true });
  expect(await page.getByRole("button", { name: /^(Send|Steer|Queue)$/ }).count()).toBe(0);
  for (const key of [undefined, "Enter", "Control+Enter"]) {
    if (key) await message.press(key);
    else await review.click({ timeout: 3000 });
    expect(await focused()).toBe("Allow");
    expect(await page.locator("#queue .chip").count()).toBe(0);
    expect(await message.inputValue()).toBe("unsent draft");
    expect(await preview.getAttribute("src")).toBe(attached);
  }
  // Enter on Allow answers it.
  await page.keyboard.press("Enter");
  const shell = live.locator(".prompt[data-tool='shell']");
  await shell.locator(".answer").waitFor();
  // From the composer, Enter brings the focus to the next prompt too; Escape denies.
  await message.focus();
  await message.press("Enter");
  expect(await focused()).toBe("Allow");
  await page.keyboard.press("Escape");

  await live.getByText("Done.").waitFor();
  await openTurns(page);
  const text = (await live.textContent())!;
  expect(text).toContain("write: allowed (by user)");
  expect(text).toContain("shell: denied");
  // The card says no change, not "+0 -0".
  expect(await live.locator(".card[data-tool='write'] .status").textContent()).toBe("no change");
  expect(await page.locator("#queue .chip").count()).toBe(0);
}, 60_000);

test("'always allow' on a prompt saves a rule, shown after it, and the next such call is not asked about", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "a.txt", content: "a\n" } } },
    { chunks: [], toolUse: { id: "toolu_w2", name: "write", input: { path: "b.txt", content: "b\n" } } },
    { chunks: [], toolUse: { id: "toolu_s1", name: "shell", input: { command: "Write-Output 'one'" } } },
    { chunks: [], toolUse: { id: "toolu_s2", name: "shell", input: { command: "Write-Output 'two'" } } },
    { chunks: ["All done."] },
  );
  await liveSession("do it all", "ask");
  const live = page.locator("#live");

  // A write: one click saves { tool: "write" }.
  await live.locator(".prompt[data-tool='write']").waitFor();
  await page.getByRole("button", { name: "Always allow write" }).click();

  // A command: the proposed prefix is offered to confirm or edit first.
  const shellPrompt = live.locator(".prompt[data-tool='shell']");
  await shellPrompt.waitFor();
  await shellPrompt.getByRole("button", { name: "Always allow…" }).click();
  const prefix = shellPrompt.getByLabel("Always allow commands starting with");
  expect(await prefix.inputValue()).toBe("Write-Output");
  // A prefix that chains commands is refused, and said so.
  await prefix.fill("Write-Output; rm");
  await shellPrompt.getByRole("button", { name: "Save rule and allow" }).click();
  await shellPrompt.locator(".error").waitFor();
  expect(await shellPrompt.locator(".error").textContent()).toContain("chains commands");
  await prefix.fill("Write-Output");
  await shellPrompt.getByRole("button", { name: "Save rule and allow" }).click();

  await live.getByText("All done.").waitFor();
  // Asked once for each tool: the second write and the second command went through by the rules.
  expect(await live.locator(".prompt").count()).toBe(2);
  const rulesFile = join(box.work, ".quartermaster", "permissions.json");
  // The saved rules are shown after their prompts, as the command line words them.
  const text = (await live.textContent())!;
  expect(text).toContain(`(always allowed from now on: every write call, saved in ${rulesFile})`);
  expect(text).toContain(`(always allowed from now on: shell commands starting with "Write-Output", saved in ${rulesFile})`);
  expect(text).toContain("write: allowed (by rule)");
  expect(text).toContain("shell: allowed (by rule)");
  expect(JSON.parse(readFileSync(rulesFile, "utf8")).rules).toEqual([{ tool: "write" }, { tool: "shell", prefix: "Write-Output" }]);
  expect(readFileSync(join(box.work, "b.txt"), "utf8")).toBe("b\n");
  await page.keyboard.press("Control+o");
  expect(await live.locator(".card[data-tool='shell'] pre.output").allTextContents()).toEqual(["one", "two"]);
}, 60_000);

test("a registered skill read shows its declared name outside exploration and keeps the path on hover", async () => {
  const folder = join(box.home, "skills", "other-folder");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "SKILL.md");
  writeFileSync(path, "---\nname: review\ndescription: Check edits\n---\nCheck the diff.");
  fake.script(
    { chunks: [], toolUse: { id: "toolu_skill", name: "read", input: { path } } },
    { chunks: [], toolUse: { id: "toolu_files", name: "ls", input: {} } },
    { chunks: ["Done."] },
  );
  await openPast(await session("review\n"));
  await page.locator("#exchange details.worked > summary").click();
  const card = page.locator("#exchange .card[data-tool='read']");
  expect(await card.isVisible()).toBe(true);
  expect(await card.locator(".tool-name").textContent()).toBe("Used skill");
  expect(await card.locator(".subject").textContent()).toBe("review");
  expect(await card.locator(".subject").getAttribute("title")).toBe(path);
});
