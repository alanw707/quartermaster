/** On Windows, set QM_CLI to the extracted qm.exe beside quartermaster.exe.
 * Uses the real project TypeScript server, a local model fixture and a temporary home. */
import { openSettingsPage } from "../test/settings-navigation.ts";
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type Script } from "../test/fake-provider.ts";
import { sandbox } from "../test/harness.ts";
import { desktopWindow } from "./bench-webview.ts";

const box = sandbox();
const server = startFakeProvider();
const write = (path: string, text: string) => writeFileSync(join(box.work, path), text);
const read = (path: string) => readFileSync(join(box.work, path), "utf8");
const name = "typescript-" + process.platform + "-" + process.arch;
const library = "node_modules/@typescript/" + name;
const lib = "export const stockCount = 42;\r\n";
const use = 'import { stockCount } from "./store";\r\nexport const result = stockCount + 1;\r\n';
const saved = "// Keep this developer comment.\r\n" + use;
const extra = use.replace("result", "extra");
const call = (id: string, name: string): Script => ({
  chunks: [],
  toolUse: { id, name, input: { path: "store.ts", symbol: "stockCount", ...(name === "rename" ? { newName: "availableCount" } : {}) } },
});
const verify = () => {
  const result = Bun.spawnSync([join(box.work, library, "lib/tsc.exe"), "--noEmit"], { cwd: box.work, windowsHide: true });
  assert.equal(result.exitCode, 0, result.stdout.toString() + result.stderr.toString());
};
const check = (renamed: boolean) => {
  for (const [file, text] of Object.entries({ "store.ts": lib, "use.ts": saved, "extra.ts": extra })) {
    assert.equal(read(file), renamed ? text.replaceAll("stockCount", "availableCount") : text);
  }
  verify();
};
const shot = async (page: import("playwright-core").Page, label: string) => {
  if (process.env.QM_RENAME_SHOT) await page.screenshot({ path: join(process.env.QM_RENAME_SHOT, "rename-" + label + ".png") });
};

try {
  cpSync(join(import.meta.dir, "..", library), join(box.work, library), { recursive: true });
  write("tsconfig.json", JSON.stringify({ compilerOptions: { noEmit: true, types: [] }, include: ["*.ts"] }));
  write("store.ts", lib);
  write("use.ts", use);
  verify();
  const app = await desktopWindow(box, server.url, false, { QM_NO_BROWSER: "1" });
  try {
    const page = app.page;
    page.setDefaultTimeout(18_000);
    const link = (name: string) => page.locator("#sidebar").getByRole("link", { name, exact: true });
    await openSettingsPage(page, "Providers");
    const card = page.locator('#providers [data-provider="anthropic"]');
    await card.getByRole("button", { name: "Log in", exact: true }).click();
    await card.getByLabel("Anthropic API key").fill("sk-ant-local-not-real");
    await card.getByRole("button", { name: "Save key" }).click();
    await card.locator(".login-state", { hasText: /^Logged in/ }).waitFor();
    await link("New session").click();
    await page.getByLabel("Project folder", { exact: true }).fill(box.work);
    await page.getByLabel("Provider", { exact: true }).selectOption("anthropic");
    await page.getByLabel("Model", { exact: true }).selectOption("claude-sonnet-4-5");
    await page.getByLabel("Permissions", { exact: true }).selectOption("ask");
    await page.getByRole("button", { name: "Start", exact: true }).click();
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    const send = async (text: string) => { await input.fill(text); await input.press("Enter"); };
    const done = (text: string) => page.locator("#live").getByText(text, { exact: true }).waitFor();
    server.script(call("index", "references"), { chunks: ["Found the original callers."] });
    await send("Find callers of stockCount.");
    await page.locator('#live .prompt[data-tool="references"]').getByRole("button", { name: "Allow", exact: true }).click();
    await done("Found the original callers.");
    assert(Buffer.from(server.requests[1]!.bytes).toString().includes("use.ts:2:"));
    write("use.ts", saved);
    server.script(call("first", "rename"), { chunks: ["The project changed. Refresh the preview."] });
    await send("Rename stockCount to availableCount.");
    const prompt = page.locator('#live .prompt[data-tool="rename"]').filter({ has: page.getByRole("button", { name: "Allow", exact: true }) });
    const allow = prompt.getByRole("button", { name: "Allow", exact: true });
    await allow.waitFor();
    assert((await prompt.textContent())!.includes("2 files"));
    write("extra.ts", extra);
    await allow.click();
    await done("The project changed. Refresh the preview.");
    assert(Buffer.from(server.requests[3]!.bytes).toString().includes("call rename again"));
    assert.equal(box.records()[0]!.filter(e => e.type === "file_changed").length, 0);
    check(false);
    console.log("Old approval refused after a new caller, all three originals intact");
    server.script(call("second", "rename"), { chunks: ["Updated all three files."] });
    await send("Refresh the rename.");
    await allow.waitFor();
    const preview = (await prompt.textContent())!;
    for (const fragment of ["3 files", "extra.ts", "use.ts", "store.ts", "availableCount"]) assert(preview.includes(fragment), preview);
    const review = prompt.getByRole("region", { name: "Proposed rename changes" });
    assert.deepEqual(await review.locator("caption").allTextContents(), ["extra.ts", "store.ts", "use.ts"]);
    assert.equal(await review.locator("tr.del").count(), 5);
    assert.equal(await review.locator("tr.add").count(), 5);
    assert((await review.locator("tr.same").allTextContents()).some(line => line.includes("Keep this developer comment.")));
    await shot(page, "review");
    await allow.focus();
    await page.keyboard.press("Shift+Tab");
    assert(await review.evaluate(node => node === node.ownerDocument.activeElement));
    const cdp = await page.context().newCDPSession(page);
    try {
      for (const width of [360, 410, 768, 1400]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 840, deviceScaleFactor: 1, mobile: false });
        const actual = await review.evaluate(node => node.ownerDocument.defaultView.innerWidth);
        console.log("Window width", width, actual);
        assert(Math.abs(actual - width) <= 1);
        await allow.scrollIntoViewIfNeeded();
        assert(await review.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
        assert(await prompt.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
        if (width === 410) await shot(page, "narrow");
      }
    } finally {
      await cdp.send("Emulation.clearDeviceMetricsOverride");
      await cdp.detach();
    }
    console.log("Paths, exact additions and deletions, keyboard focus and four review widths passed");
    await allow.click();
    await done("Updated all three files.");
    check(true);
    const record = box.records()[0]!;
    assert.equal(record.filter(e => e.type === "file_changed" && e.by === "rename").length, 3);
    const id = record.find(e => e.type === "session_start")!.sessionId;
    console.log("New preview approved, 3 checkpointed files, comment and CRLF preserved, tsc passed");
    await app.stop();
    const reopened = await desktopWindow(box, server.url, false, { QM_NO_BROWSER: "1" });
    try {
      const again = reopened.page;
      await again.locator('#sidebar [data-session="' + id + '"]').getByRole("link").click();
      await again.getByText("Updated all three files.", { exact: true }).first().waitFor();
      const drawer = again.locator("#drawer");
      if (!await drawer.isVisible()) await again.getByRole("button", { name: "Tools panel", exact: true }).click();
      await drawer.locator("#analysis-view").selectOption("changes");
      await drawer.getByRole("button", { name: "Restore turn 3", exact: true }).click();
      const restore = drawer.getByRole("button", { name: "Restore 3 files", exact: true });
      await restore.waitFor();
      await shot(again, "restore");
      await restore.click();
      await drawer.getByText(/Restored turn 3: 3 files/).waitFor();
      check(false);
      console.log("Exact restore after restart, external edits retained, tsc passed");
    } finally {
      await reopened.stop();
    }
  } catch (error) {
    if (!app.page.isClosed()) {
      await shot(app.page, "problem");
      await app.stop();
    }
    throw error;
  }
} finally {
  await server.stop();
  box.cleanup();
}
console.log("Record rebuild passed");
