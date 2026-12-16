/** Keyboard-only Windows walkthrough. Set QM_CLI to the packaged qm.exe.
 * A disposable home, working directory and scripted local provider keep the
 * walkthrough independent of the developer's accounts and sessions. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator } from "playwright-core";
import { startFakeProvider, type Script } from "../test/fake-provider.ts";
import { sandbox } from "../test/harness.ts";
import { desktopWindow } from "./bench-webview.ts";

const box = sandbox();
const fake = startFakeProvider();
const write = (id: string, content: string): Script => ({
  chunks: [], toolUse: { id, name: "write", input: { path: "new.txt", content } },
});

try {
  assert.equal((await box.run(["login", "anthropic"], "sk-ant-fake-key\n")).code, 0);
  const app = await desktopWindow(box, fake.url, false, { QM_NO_BROWSER: "1" });
  const { page } = app;
  const key = (k: string) => page.keyboard.press(k);
  const focused = (target: Locator) => target.evaluate(el => el.ownerDocument.activeElement === el);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const message = page.locator("#composer textarea[name=text]");
  const ready = () => button("Send").and(page.locator(":enabled")).waitFor();

  async function reach(target: Locator, reverse = false) {
    await target.waitFor();
    for (let i = 0; i < 65; i++) {
      if (await focused(target)) return;
      await key(reverse ? "Shift+Tab" : "Tab");
    }
    throw Error("Unreachable by keyboard: " + target);
  }

  async function choose(name: string, value: string) {
    const pick = page.locator(`#new-session-form select[name="${name}"]`);
    await reach(pick);
    await page.waitForFunction(`[...document.querySelector('#new-session-form select[name="${name}"]').options].some(o => o.value === '${value}')`);
    const index = await pick.evaluate((el: any, v) => [...el.options].findIndex(o => o.value === v), value);
    await key("Home");
    for (let i = 0; i < index; i++) await key("ArrowDown");
    assert.equal(await pick.inputValue(), value);
  }

  async function send(text: string) {
    await ready();
    await reach(message);
    await page.keyboard.type(text);
    await key("Enter");
  }

  try {
    page.setDefaultTimeout(15_000);
    await reach(page.locator("#sidebar").getByRole("link", { name: "New session", exact: true }));
    await key("Enter");
    await choose("provider", "anthropic");
    await choose("model", "claude-sonnet-4-5");
    await reach(page.locator("#new-session-form input[name=cwd]"));
    await key("Control+a");
    await page.keyboard.type(box.work);
    await choose("permissionLevel", "ask");
    await reach(button("Start"));
    await key("Enter");
    await ready();
    await reach(message);
    await page.keyboard.type("draft text");

    const model = page.locator("#composer .model-button");
    await reach(model);
    await key("Enter");
    await page.locator("#model-menu").waitFor();
    await key("Escape");
    await page.locator("#model-menu").waitFor({ state: "detached" });
    assert(await focused(model));
    await key("ArrowDown");
    await page.locator("#model-menu [role=menuitemradio]:focus").waitFor();
    await key("End");
    await key("Home");
    await key("Escape");
    assert(await focused(model));

    const level = page.getByLabel("Thinking level", { exact: true });
    await key("Tab");
    assert(await focused(level));
    assert.equal(await level.inputValue(), "medium");
    for (const [arrow, value] of [["ArrowUp", "low"], ["ArrowDown", "medium"]] as const) {
      await key(arrow);
      await page.waitForFunction(`document.querySelector('.thinking-control select:enabled:not([aria-disabled="true"])')?.value === '${value}'`);
      assert(await focused(level));
    }
    assert.equal(await message.inputValue(), "draft text");
    assert.equal(fake.requests.length, 0);
    console.log("Keyboard setup, menu dismissal, navigation and thinking changes kept focus and draft.");

    await reach(message, true);
    await key("Control+a");
    await key("Backspace");
    fake.script(write("blocked", "first"), write("accepted", "second"), { chunks: ["Finished."] });
    await page.keyboard.type("Propose changes");
    await page.keyboard.down("Enter");
    const prompt = page.locator("#live .prompt").filter({ has: button("Allow") });
    const path = join(box.work, "new.txt");
    await prompt.filter({ hasText: "first" }).waitFor();
    // The prompt must not steal focus or consume a repeat of the submit key.
    assert(await focused(message));
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    assert(!existsSync(path));
    assert.equal(fake.requests.length, 1);
    // A fresh Enter from the composer explicitly focuses the pending question.
    await page.keyboard.down("Enter");
    assert(await focused(button("Allow")));
    // Repeating this focus key must not grant permission either.
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    const cdp = await page.context().newCDPSession(page);
    try {
      const { nodes } = await cdp.send("Accessibility.getFullAXTree");
      for (const name of ["Allow", "Deny"]) {
        const decision = nodes.find(n => n.role?.value === "button" && n.name?.value === name);
        assert.equal(decision?.description?.value, "Permission needed to write new.txt (5 characters):");
      }
    } finally {
      await cdp.detach();
    }
    assert.equal(fake.requests.length, 1);
    console.log("Held Enter left the write pending. Allow and Deny exposed the filename to assistive technology.");
    for (const [text, action] of [["first", "Escape"], ["second", "Enter"]] as const) {
      await prompt.filter({ hasText: text }).waitFor();
      await reach(button("Allow"));
      assert(!existsSync(path));
      await key(action);
    }
    await ready();
    assert.equal(readFileSync(path, "utf8"), "second");
    console.log("Escape denied the first write. Enter allowed the second. Disk contents matched.");

    fake.script({ chunks: ["In progress", " done"], holdLast: true });
    await send("Start a reply");
    await page.getByText("In progress", { exact: true }).waitFor();
    await reach(message);
    await page.keyboard.type("save for later");
    await key("Escape");
    await ready();
    assert.equal(await message.inputValue(), "save for later");
    assert.equal(fake.requests.length, 4);
    console.log("Escape stopped the reply without sending or losing the draft.");
  } catch (error) {
    if (process.env.QM_CHECK_SCREEN) await page.screenshot({ path: process.env.QM_CHECK_SCREEN });
    throw error;
  } finally {
    fake.release();
    await app.stop();
  }
} finally {
  await fake.stop();
  box.cleanup();
}
