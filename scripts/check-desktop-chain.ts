/** Windows release check. Exercise auto-continue and memory in the extracted
 * app with a disposable project, local provider and synthetic token counts. */
import type { Page } from "playwright-core";
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type Script } from "../test/fake-provider.ts";
import { sandbox } from "../test/harness.ts";
import { desktopWindow } from "./bench-webview.ts";

const box = sandbox();
const server = startFakeProvider();
const call = (id: string, name: string, input: Record<string, unknown>): Script => ({ chunks: [], toolUse: { id, name, input } });
const project = join(box.work, ".quartermaster");
const memories = join(project, "memory");
const query = "Run the widget tests with bun";
const plan = [
  { content: "Find the widget", status: "done" },
  { content: "Rename it", status: "in_progress" },
  { content: "Run the tests", status: "pending" },
];
const proposal = {
  action: "add", layer: "project", type: "mistake",
  description: "Rename widgets with the rename script", body: "Run `scripts/rename.ts`.",
};
const messages = (index: number) => JSON.stringify(server.requests.at(index)!.json.messages);

async function withDesktop<T>(check: (page: Page) => Promise<T>): Promise<T> {
  const app = await desktopWindow(box, server.url, false, { QM_NO_BROWSER: "1" });
  try {
    app.page.setDefaultTimeout(25_000);
    return await check(app.page);
  } catch (error) {
    if (process.env.QM_CHECK_SCREEN) await app.page.screenshot({ path: process.env.QM_CHECK_SCREEN });
    throw error;
  } finally {
    server.release();
    await app.stop();
  }
}

async function newSession(page: Page) {
  await page.locator("#sidebar").getByRole("link", { name: "New session", exact: true }).click();
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByLabel("Provider", { exact: true }).selectOption("anthropic");
  await page.getByLabel("Model", { exact: true }).selectOption("claude-sonnet-4-5");
  await page.getByLabel("Permissions", { exact: true }).selectOption("ask");
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const send = async (text: string) => { await input.fill(text); await input.press("Enter"); };
  const done = (text: string) => page.locator("#live").getByText(text, { exact: true }).waitFor();
  const ready = async () => {
    await page.getByRole("button", { name: "Send", exact: true }).and(page.locator(":enabled")).waitFor();
  };
  await ready();
  return { ready, send, done };
}

try {
  // Populate the search index with unrelated documents as well so BM25 can distinguish rare terms.
  cpSync(join(import.meta.dir, "..", "test", "fixtures", "memory", "project"), memories, { recursive: true });
  writeFileSync(join(project, "config.json"), JSON.stringify({
    handoff: { contextShare: 0.4, autoContinue: true, autoContinueLimit: 2 },
    memory: { recall: true },
  }));
  writeFileSync(join(memories, "use-bun-1a2b3c.md"), '---\ndescription: "' + query + '"\ntype: "project"\n---\n\nUse `bun test`.\n');
  const memoryId = await withDesktop(async page => {
    const link = (name: string) => page.locator("#sidebar").getByRole("link", { name, exact: true });
    await link("Providers").click();
    const card = page.locator('#providers [data-provider="anthropic"]');
    await card.getByRole("button", { name: "Log in", exact: true }).click();
    await card.getByLabel("Anthropic API key").fill("sk-ant-local-not-real");
    await card.getByRole("button", { name: "Save key" }).click();
    await card.locator(".login-state", { hasText: /^Logged in/ }).waitFor();
    const { ready, send, done } = await newSession(page);
    // 40% of the default 90% cap on 200k is 72,000. Test one token below and exactly at it.
    server.script(
      call("find", "memory_search", { query }),
      call("get", "memory_get", { id: "use-bun-1a2b3c" }),
      { chunks: ["Found the test command."], usage: { input: 71_899, output: 100 } },
    );
    await send(query);
    await done("Found the test command.");
    await ready();
    assert.equal(server.requests.length, 3);
    assert(messages(0).includes("use-bun-1a2b3c"));
    assert(box.records()[0]!.some(e => e.type === "user_message" && e.by === "memory"));
    assert(JSON.stringify(server.requests[1]!.json.messages.at(-1)).includes("use-bun-1a2b3c"));
    assert(messages(2).includes("Use `bun test`."));
    assert.equal(box.records().length, 1);
    console.log("Recall, search and read succeeded below the Handoff threshold.");

    const summary = "## Goal\nRename the widget.\n\n## Next steps\nFinish the remaining checks.";
    server.script(
      call("tasks", "tasks", { items: plan }),
      { chunks: ["Found", " it."], holdLast: true, usage: { input: 71_900, output: 100 } },
      { chunks: [summary] },
      { chunks: ["Continuing the widget work."] },
    );
    await send("Plan the rename and check the widget.");
    await done("Found");
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const draft = "Double check the widget before shipping.";
    await input.fill(draft);
    server.release();
    await done("Continuing the widget work.");
    await ready();
    const records = box.records();
    assert.equal(records.length, 2);
    const next = records.find(r => r.some(e => e.type === "started_from"))!;
    const first = records.find(r => r !== next)!;
    const usage = first.filter(e => e.type === "turn_usage").slice(0, 2);
    assert.deepEqual(usage.map(e => (e.context as { tokens: number }).tokens), [71_999, 72_000]);
    const from = next.find(e => e.type === "started_from")!;
    assert.equal(from.sessionId, first[0]!.sessionId);
    assert.equal(from.autoContinueCount, 1);
    assert.equal(await input.inputValue(), draft);
    const picker = page.getByRole("combobox", { name: "Switch open session" });
    await picker.selectOption(String(first[0]!.sessionId));
    await page.locator("#handoff-started").getByRole("link", { name: String(next[0]!.sessionId) }).click();
    await ready();
    assert.equal(await input.inputValue(), draft);
    assert(!server.requests.some(request => JSON.stringify(request.json).includes(draft)));
    console.log("Unsent text survived auto-continue and a round trip to the earlier tab.");
    assert(next.some(e => e.type === "user_message" && e.by === "tasks"));
    assert(messages(-1).includes("[in progress] Rename it"));
    assert(messages(-1).includes("[pending] Run the tests"));
    assert(!messages(-1).includes("Find the widget"));
    assert(messages(-1).includes("Finish the remaining checks."));
    console.log("Auto-continue reached 40% of the cap once. The new session received the Handoff and only open tasks.");

    server.script(
      call("finish", "tasks", { items: plan.map(item => ({ ...item, status: "done" })) }),
      { chunks: ["Tasks finished."] },
      { chunks: ["```json\n" + JSON.stringify({ proposals: [proposal] }) + "\n```"] },
    );
    await send("Finish the work.");
    await done("Tasks finished.");
    await ready();
    await send("/retro");
    const session = () => box.records().find(r => r[0]!.sessionId === next[0]!.sessionId)!;
    for (let i = 0; i < 100 && !session().some(e => e.type === "improvement_proposal"); i++) await Bun.sleep(100);
    const add = session().find(e => e.type === "improvement_proposal");
    assert(add && add.kind === "memory_add" && add.by === "retro");
    assert(typeof add.memoryId === "string" && /^rename-widgets-with-the-rename-script-[0-9a-f]{6}$/.test(add.memoryId));
    const target = join(memories, add.memoryId + ".md");
    assert.equal(add.target, target);
    await ready();
    await page.getByRole("button", { name: "End session", exact: true }).click();
    await page.getByRole("group", { name: "End session?" }).getByRole("button", { name: "Yes" }).click();
    await page.locator("#live").getByText("Session ended by user").waitFor();
    const drawer = page.locator("#drawer");
    if (!await drawer.isVisible()) await page.locator("#drawer-toggle").click();
    await drawer.getByRole("tab", { name: "Proposals" }).click();
    const added = drawer.getByRole("listitem", { name: "Add memory " + add.memoryId });
    await added.waitFor();
    if (process.env.QM_CHECK_PREVIEW) await page.getByRole("button", { name: /^Dismiss: 1 Improvement/ }).waitFor({ state: "hidden" });
    assert((await added.locator("table.diff tr.add").allTextContents()).join("\n").includes(proposal.body));
    assert(!existsSync(target));
    if (process.env.QM_CHECK_PREVIEW) await page.screenshot({ path: process.env.QM_CHECK_PREVIEW });
    await added.getByRole("button", { name: "Accept", exact: true }).click();
    await added.waitFor({ state: "detached" });
    const text = readFileSync(target, "utf8");
    assert(text.includes(proposal.body));
    assert(text.includes(String(next[0]!.sessionId)));
    assert.match(text, /^approved: "\d{4}-\d{2}-\d{2}"$/m);
    assert.match(text, /^verified: "\d{4}-\d{2}-\d{2}"$/m);
    assert.deepEqual(session().filter(e => e.type === "proposal_decision").map(e => e.decision), ["accepted"]);
    console.log("Retrospective diff, explicit acceptance, source and approval dates verified.");
    return add.memoryId;
  });

  await withDesktop(async page => {
    const { send, done } = await newSession(page);
    server.script(call("saved", "memory_get", { id: memoryId }), { chunks: ["Found the rename script."] });
    await send(proposal.description);
    await done("Found the rename script.");
    assert(messages(-2).includes(memoryId));
    assert(messages(-1).includes(proposal.body));
    assert.equal(box.records().length, 3);
    console.log("After restart an independent session recalled and read the accepted project memory.");
  });
} finally {
  await server.stop();
  box.cleanup();
}
console.log("All three desktop records rebuilt.");
