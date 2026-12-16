/** Run with QM_CLI pointing to the packaged Windows CLI. Measures layout, not human opinions. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { desktopWindow } from "./bench-webview.ts";
import { sandbox } from "../test/harness.ts";
import { startFakeProvider } from "../test/fake-provider.ts";
import { openSettingsPage } from "../test/settings-navigation.ts";

assert(process.env.QM_CLI, "Set QM_CLI to the installed qm.exe");
for (const key of Object.keys(process.env)) {
  if (/^QM_(INSTALL.*|APP_PID|WINDOW_GRAPHICS|NATIVE_LOOPBACK)$/.test(key)) delete process.env[key];
}
const sizes = [[1366, 768], [1024, 640], [1440, 900]] as const;
const results = [];
for (const profile of ["fresh", "returning"]) {
  const box = sandbox();
  const fake = startFakeProvider();
  process.env.QM_COPILOT_HOME = join(box.home, "copilot");
  process.env.QM_PI_HOME = join(box.home, "pi");
  try {
    for (const args of [["init", "-q"], ["commit", "--allow-empty", "-qm", "fixture"]]) {
      assert.equal(Bun.spawnSync(["git", "-C", box.work, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args]).exitCode, 0);
    }
    assert.equal((await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n")).code, 0);
    if (profile === "returning") {
      fake.script({ chunks: ["Done."] });
      const prior = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], "Prior conversation\n", { QM_ANTHROPIC_BASE_URL: fake.url });
      assert.equal(prior.code, 0);
    }
    const app = await desktopWindow(box, fake.url, false);
    const { page } = app;
    try {
      page.setDefaultTimeout(8000);
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        await page.locator("#sidebar").getByRole("link", { name: "New session", exact: true }).click();
        const folder = page.getByLabel("Project folder", { exact: true });
        await page.getByLabel("Provider", { exact: true }).selectOption("anthropic");
        await page.getByLabel("Model", { exact: true }).selectOption("claude-sonnet-4-5");
        await folder.fill("");
        const start = page.locator('#new-session-form button[type="submit"]');
        const requiresFolder = await start.isDisabled();
        await folder.fill(box.work);
        await page.getByRole("radiogroup", { name: "Work in" }).waitFor();
        const startVisible = await start.evaluate(el => {
          const r = el.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= el.ownerDocument.defaultView!.innerHeight && el.contains(el.ownerDocument.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        });
        await openSettingsPage(page, "Settings");
        const rows = page.locator("#settings-table tbody tr:visible");
        await rows.first().waitFor();
        const layout = await rows.evaluateAll(elements => {
          const { innerWidth, innerHeight } = elements[0]!.ownerDocument.defaultView!;
          const rects = elements.map(e => e.getBoundingClientRect());
          return { width: innerWidth, height: innerHeight, top: Math.round(rects[0]!.top), whole: rects.filter(r => r.top >= 0 && r.bottom <= innerHeight).length };
        });
        // WebView2 rounds fractional device pixels; retain the actual dimensions in the report.
        assert(Math.abs(layout.width - width) <= 1);
        assert(Math.abs(layout.height - height) <= 1);
        const search = page.getByRole("searchbox", { name: "Search settings" });
        await search.fill("Memory Integrity");
        await rows.filter({ hasText: /memory integrity/i }).first().waitFor();
        await search.press("Escape");
        assert.equal(await search.inputValue(), "");
        results.push({ profile, ...layout, requiresFolder, startVisible, memorySearch: true });
      }
    } finally { await app.stop(); }
  } finally {
    await fake.stop();
    box.cleanup();
  }
}
const failures = results.filter(row => !row.startVisible || (Math.abs(row.height - 768) <= 1 && (row.top > row.height / 3 || row.whole < 6)));
console.log(JSON.stringify({ build: Bun.spawnSync([process.env.QM_CLI, "--version"]).stdout.toString().trim(), results, layoutFailures: failures.length }));
if (Bun.argv.includes("--enforce") && failures.length) process.exitCode = 1;
