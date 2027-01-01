/** Windows release smoke test. QM_CLI must point at the extracted CLI.
 * Nothing is installed. Provider, skill, extension, home and MCP server are all local. */
import { openSettingsPage } from "../test/settings-navigation.ts";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Script } from "../test/fake-provider.ts";
import { sandbox } from "../test/harness.ts";
import { desktopFixture } from "./desktop-fixtures.ts";

const box = sandbox();
const fixture = desktopFixture(box);
const server = fixture.server;
const fixtures = join(import.meta.dir, "..", "test", "fixtures");
const calls = join(box.home, "server-starts.txt");
const notes = join(box.work, "notes.txt");
const skill = join(box.work, ".agents", "skills", "review", "SKILL.md");
const call = (id: string, name: string, input: Record<string, unknown>): Script => ({ chunks: [], toolUse: { id, name, input } });
const { output } = fixture;
try {
  mkdirSync(box.home, { recursive: true });
  mkdirSync(join(skill, ".."), { recursive: true });
  writeFileSync(skill, "---\nname: review\ndescription: Review a change\nargument-hint: <file>\n---\nReview $1 for bugs.\n");
  cpSync(join(fixtures, "extensions", "dialogs"), join(box.work, ".quartermaster", "extensions"), { recursive: true });
  const fx = {
    command: process.execPath,
    args: [join(fixtures, "mcp", "stdio-server.ts")],
    env: { MCP_FIXTURE_LOG: calls, MCP_FIXTURE_NOTES: notes },
  };
  writeFileSync(join(box.home, "mcp.json"), JSON.stringify({ mcpServers: { fx } }));
  const app = await fixture.launch();
  try {
    const page = app.page;
    page.setDefaultTimeout(25_000);
    const link = (name: string) => page.locator("#sidebar").getByRole("link", { name, exact: true });
    await fixture.login(page);
    // A new session discovers MCP tools from a refreshed catalogue, not a cold server.
    await openSettingsPage(page, "Settings");
    await page.getByRole("button", { name: "MCP", exact: true }).click();
    await page.getByRole("button", { name: "Refresh fx" }).click();
    await page.locator('#mcp-table tr[data-server="fx"] .catalogue .ok').waitFor();
    const starts = () => readFileSync(calls, "utf8").trim().split("\n").length;
    assert.equal(starts(), 1);
    await link("New session").click();
    await page.getByLabel("Project folder", { exact: true }).fill(box.work);
    await fixture.select(page);
    await page.getByLabel("Permissions", { exact: true }).selectOption("ask");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const send = async (text: string) => { await input.fill(text); await input.press("Enter"); };
    const done = (text: string) => page.locator("#live").getByText(text, { exact: true }).waitFor();
    const modal = page.getByRole("dialog");
    const ready = async () => {
      await page.getByRole("button", { name: "Send", exact: true }).and(page.locator(":enabled")).waitFor();
    };
    await ready();
    await send("/ask");
    await modal.getByRole("heading", { name: "Go ahead?" }).waitFor();
    await modal.getByRole("button", { name: "Yes" }).click();
    await modal.getByRole("button", { name: "green" }).click();
    const field = modal.getByRole("textbox", { name: "Your name" });
    await field.fill("Ada");
    await field.press("Enter");
    await modal.waitFor({ state: "detached" });
    const dialogs = page.locator("#live .dialog-item");
    await dialogs.nth(3).waitFor();
    assert((await dialogs.allTextContents()).join(" ").includes('Your name → "Ada"'));
    assert.equal(server.requests.length, 0);
    console.log("Project command, confirmation, selection and input passed");
    await ready();
    server.script({ chunks: ["Review complete."] });
    await send("/review src/app.ts");
    await done("Review complete.");
    assert(Buffer.from(server.requests[0]!.bytes).toString().includes("Review src/app.ts for bugs."));
    await ready();
    server.script(call("skill", "read", { path: skill }), call("confirm", "use_tool", { name: "check", arguments: {} }), { chunks: ["Confirmation received."] });
    await send("Read the review instructions and ask for confirmation.");
    await modal.getByRole("heading", { name: "Carry on?" }).waitFor();
    await modal.getByRole("button", { name: "Yes" }).click();
    await done("Confirmation received.");
    assert(output("skill").includes("Review $1 for bugs."));
    assert.equal(output("confirm"), "confirmed: true");
    assert.equal(starts(), 1);
    console.log("Skill argument expansion, model-issued skill read and extension tool passed. MCP is still stopped.");
    await ready();
    server.script(
      call("lookup", "tool_search", { query: "echo" }),
      call("echo", "use_tool", { name: "mcp__fx__echo", arguments: { text: "local echo" } }),
      call("denied", "use_tool", { name: "mcp__fx__note", arguments: { text: "not approved" } }),
      call("approved", "use_tool", { name: "mcp__fx__note", arguments: { text: "only this line" } }),
      { chunks: ["Finished the local check."] },
    );
    await send("Find the note service, then try the local tools.");
    const prompt = page.locator("#live .prompt").filter({ has: page.getByRole("button", { name: "Allow", exact: true }) });
    await prompt.filter({ hasText: "local echo" }).getByRole("button", { name: "Allow", exact: true }).click();
    await prompt.filter({ hasText: "not approved" }).getByRole("button", { name: "Deny", exact: true }).click();
    await prompt.filter({ hasText: "only this line" }).getByRole("button", { name: "Allow", exact: true }).click();
    await done("Finished the local check.");
    assert(output("lookup").includes("mcp__fx__echo"));
    assert.equal(output("echo"), "echo: local echo");
    assert.equal(readFileSync(notes, "utf8"), "only this line\n");
    assert.equal(starts(), 2);
    console.log("One lazy MCP start, tool discovery, echo, denied write and single approved write passed.");
    await ready();
    server.script({ chunks: ["Working ", "on the task."], holdLast: true }, { chunks: ["Steer received", "."], holdLast: true }, { chunks: ["All done."] });
    await send("Start a long turn.");
    await done("Working");
    const gate = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    await page.route("**/queue", async route => {
      const response = await route.fetch();
      pending.resolve();
      await gate.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await input.fill("Use the local notes");
      await input.press("Control+Enter");
      await Promise.race([pending.promise, page.waitForTimeout(5000).then(() => { throw Error("No queue request"); })]);
      assert(await page.locator('#composer button[type="submit"]').isDisabled());
      await input.pressSequentially("Summarize afterwards");
      assert.equal(await input.inputValue(), "Summarize afterwards");
    } finally {
      gate.resolve();
    }
    await done("Steer received");
    await page.locator('#composer button[type="submit"]:enabled').waitFor();
    assert.equal(await input.inputValue(), "Summarize afterwards");
    await input.press("Enter");
    await page.locator("#queue .chip", { hasText: "Summarize afterwards" }).waitFor();
    server.release();
    await done("All done.");
    assert.equal(readFileSync(notes, "utf8"), "only this line\n");
    const deliveries = box.records()[0]!.filter(e => e.type === "user_message" && e.delivery).map(e => (e as any).delivery);
    assert.deepEqual(deliveries, ["steer", "followUp"]);
    console.log("Delayed acknowledgement preserved the draft. Steer and follow-up delivered once and in order.");
  } catch (error) {
    if (process.env.QM_CHECK_SCREEN) await app.page.screenshot({ path: process.env.QM_CHECK_SCREEN });
    throw error;
  } finally {
    server.release();
    await app.stop();
  }
} finally {
  await fixture.stop();
  box.cleanup();
}
console.log("Desktop extension record rebuilt.");
