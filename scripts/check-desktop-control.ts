/** Native approval regression check. Use a packaged QM_CLI. Never approve a real desktop action. */
import assert from "node:assert/strict";
import { startFakeProvider } from "../test/fake-provider.ts";
import { eventually, sandbox } from "../test/harness.ts";
import { desktopWindow } from "./bench-webview.ts";

const box = sandbox();
const fake = startFakeProvider();
try {
  assert.equal((await box.run(["login", "anthropic"], "sk-ant-fake-key\n")).code, 0);
  fake.script(
    { chunks: [], toolUse: { id: "first", name: "windows_desktop", input: { action: "screenshot" } } },
    { chunks: [], toolUse: { id: "second", name: "windows_desktop", input: { action: "keypress", key: "ArrowDown" } } },
    { chunks: ["Done."] },
  );
  const app = await desktopWindow(box, fake.url, true, { QM_SUGGESTIONS: "0" }, false,
    { desktop: { control: true }, updates: { check: false } }, "center");
  try {
    const { page } = app;
    const post = (path: string, body: unknown) => app.api(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const started = await post("/api/sessions", {
      provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo", mode: "lead",
    });
    assert.equal(started.status, 201);
    const { id } = await started.json() as { id: string };
    const base = "/api/sessions/" + id;
    await post(base + "/messages", { text: "Check the screen" });
    const input = page.getByRole("textbox", { name: "One-time answer" }).first();
    await input.waitFor({ timeout: 15000 });
    assert.equal(await page.getByText(/Always allow windows_desktop/).count(), 0);
    const approve = page.getByRole("button", { name: "Allow once", exact: true }).first();
    assert.ok(await approve.isDisabled());
    for (const answer of ["allow", "always"]) {
      assert.equal((await post(base + "/permissions/first", { answer })).status, 400);
    }
    const deny = page.getByRole("button", { name: "Deny", exact: true }).first();
    await deny.click();
    await page.getByText(/Press and release ArrowDown/).first().waitFor({ timeout: 10000 });
    assert.equal(await input.inputValue(), "");
    const challenge = /Type (yes [a-f0-9]{8}) within/.exec(await input.locator("xpath=ancestor::*[contains(@class,'prompt')][1]").innerText())?.[1];
    assert.ok(challenge);
    await input.fill(challenge === "yes 00000000" ? "yes 11111111" : "yes 00000000");
    assert.ok(await approve.isDisabled());
    await input.fill(challenge);
    assert.ok(await approve.isEnabled());
    await input.press("Escape");
    await page.locator(".cc-thread").getByText("Done.", { exact: true }).first().waitFor({ timeout: 10000 });
    assert.equal(box.records().flat().filter(e => e.type === "permission" && e.decision === "denied").length, 2);
    console.log("Native desktop approval requires a fresh answer. Button and Escape denied both actions.");
  } finally {
    await app.stop();
  }
} finally {
  await fake.stop();
  await eventually("release WebView2 profile", () => {
    try { box.cleanup(); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error; return false; }
  }, { timeout: 70000, interval: 500 });
}
