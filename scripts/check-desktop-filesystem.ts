/** Windows desktop integration check against @modelcontextprotocol/server-filesystem.
 * Set QM_CLI to qm.exe and pass the server's dist/index.js as the first argument.
 * No downloads, account access or edits to the installed configuration. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { startFakeProvider, type Script } from "../test/fake-provider.ts";
import { sandbox } from "../test/harness.ts";
import { desktopWindow } from "./bench-webview.ts";

const node = Bun.which("node");
assert(node && process.argv[2], "Supply the filesystem server entry point and put node on PATH");
const entry = resolve(process.argv[2]);
const manifest = JSON.parse(readFileSync(resolve(entry, "../../package.json"), "utf8"));
assert.equal(manifest.name, "@modelcontextprotocol/server-filesystem");
assert(existsSync(entry));
console.log("Filesystem MCP", manifest.version);
const box = sandbox();
const provider = startFakeProvider();
const folder = join(box.work, "sample files");
const path = join(folder, "Résumé 東京.txt");
const original = "Café, 東京 — original\n";
const approved = "Approved change — résumé\n";
const starts = join(box.home, "starts.txt");
const probe = join(box.home, "start.cjs");
const catalogue = join(box.home, "mcp-catalogue", "files.json");
const processes = () => existsSync(starts) ? readFileSync(starts, "utf8").trim().split("\n").map(Number) : [];
const count = () => processes().length;
function checkServer(running: boolean) {
  const pid = processes().at(-1);
  assert(pid && Number.isInteger(pid));
  const status = Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference = 'Stop'; $p = Get-Process | Where-Object Id -eq " + pid + "; " +
    (running ? "if (!$p -or $p.ProcessName -ne 'node') { exit 1 }" : "if ($p -and !$p.WaitForExit(5000)) { exit 1 }") + "; exit 0",
  ], { windowsHide: true, timeout: 10000 });
  assert.equal(status.exitCode, 0, running ? "Expected live filesystem server" : "Server still running after session end");
}
const call = (id: string, name: string, input: Record<string, unknown>): Script => ({ chunks: [], toolUse: { id, name, input } });
const search = (id: string, tool: string) => call(id, "tool_search", { query: tool.replaceAll("_", " ") });
const use = (id: string, tool: string, args: Record<string, unknown>) =>
  call(id, "use_tool", { name: "mcp__files__" + tool, arguments: args });
const output = (id: string) => {
  const matches = box.records().flat().filter(e => e.type === "tool_result" && (e.message as any).toolCallId === id);
  assert.equal(matches.length, 1, id);
  const result = matches[0]!;
  assert(result.type === "tool_result");
  return (result.message as any).content[0].text as string;
};

try {
  assert.equal((await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n")).code, 0);
  mkdirSync(folder);
  writeFileSync(path, original);
  const skill = join(box.work, ".agents", "skills", "review-note");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "---\nname: review-note\ndescription: Read a note\n---\nLook up the filesystem reader and review note $1.\n");
  // Observe real process starts without modifying the server or its protocol.
  writeFileSync(probe, `require("node:fs").appendFileSync(${JSON.stringify(starts)}, process.pid + "\\n")`);
  const files = { command: node, args: ["--require", probe, entry, folder] };
  writeFileSync(join(box.home, "mcp.json"), JSON.stringify({ mcpServers: { files } }));
  const app = await desktopWindow(box, provider.url, false, { QM_NO_BROWSER: "1" });
  try {
    const { page } = app;
    page.setDefaultTimeout(20000);
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const send = async (text: string) => {
      await page.getByRole("button", { name: "Send", exact: true }).and(page.locator(":enabled")).waitFor();
      await input.fill(text);
      await input.press("Enter");
    };
    const done = (text: string) => page.locator("#live").getByText(text, { exact: true }).waitFor();
    const start = async () => {
      await page.locator("#sidebar").getByRole("link", { name: "New session", exact: true }).click();
      await page.getByLabel("Project folder", { exact: true }).fill(box.work);
      await page.getByLabel("Provider", { exact: true }).selectOption("anthropic");
      await page.getByLabel("Model", { exact: true }).selectOption("claude-sonnet-4-5");
      await page.getByLabel("Permissions", { exact: true }).selectOption("ask");
      await page.getByRole("button", { name: "Start", exact: true }).click();
      await input.waitFor();
    };
    const end = async () => {
      checkServer(true);
      await page.getByRole("button", { name: "End session", exact: true }).click();
      await page.getByRole("group", { name: "End session?" }).getByRole("button", { name: "Yes" }).click();
      await input.waitFor({ state: "detached" });
      checkServer(false);
    };
    await start();
    provider.script({ chunks: ["Ready to review."] });
    await send("Wait for the note.");
    await done("Ready to review.");
    assert.equal(count(), 0);
    assert(!existsSync(catalogue));
    provider.script(search("cold", "read_text_file"), use("read", "read_text_file", { path }), { chunks: ["Note read."] });
    await send("/review-note quarterly");
    await done("Note read.");
    assert(JSON.stringify(provider.requests[1]!.json.messages).includes("review note quarterly."));
    assert(output("cold").includes("\nmcp__files__read_text_file (from "));
    assert.equal(output("read"), original);
    assert.equal(count(), 1);
    assert(existsSync(catalogue));
    console.log("Skill argument, lazy start, tool discovery and Unicode read passed.");
    provider.script(search("write", "write_file"),
      use("denied", "write_file", { path, content: "Denied change" }),
      use("allowed", "write_file", { path, content: approved }),
      { chunks: ["Review complete."] });
    await send("Propose two edits separately.");
    const prompt = page.locator("#live .prompt");
    await prompt.filter({ hasText: "Denied change" }).getByRole("button", { name: "Deny", exact: true }).click();
    const allow = prompt.filter({ hasText: "Approved change" }).getByRole("button", { name: "Allow", exact: true });
    await allow.waitFor();
    assert.equal(readFileSync(path, "utf8"), original);
    await allow.click();
    await done("Review complete.");
    assert(output("write").includes("\nmcp__files__write_file (from "));
    assert.equal(readFileSync(path, "utf8"), approved);
    assert(output("allowed").includes("Successfully wrote"));
    assert.equal(count(), 1);
    await end();
    console.log("Denied write preserved original bytes. Approved change matched disk. One server start.");
    await start();
    provider.script(search("cached", "read_text_file"), { chunks: ["Tool found."] });
    await send("Look up the reader without using it.");
    await done("Tool found.");
    assert(output("cached").includes("\nmcp__files__read_text_file (from "));
    assert.equal(count(), 1);
    provider.script(use("again", "read_text_file", { path }), { chunks: ["Checked again."] });
    await send("Read the saved note.");
    await done("Checked again.");
    assert.equal(output("again"), approved);
    assert.equal(count(), 2);
    await end();
    assert.equal(box.recordFiles().length, 2);
    console.log("Both filesystem processes were live before End session and exited while the desktop stayed open.");
    console.log("Warm lookup reused the catalogue. First call in the second session restarted the server and read the approved bytes.");
  } catch (error) {
    if (process.env.QM_CHECK_SCREEN) await app.page.screenshot({ path: process.env.QM_CHECK_SCREEN });
    throw error;
  } finally {
    await app.stop();
  }
} finally {
  await provider.stop();
  box.cleanup();
}
console.log("Both records rebuilt.");
