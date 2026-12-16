import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

test("a saved Home draft survives restart, never sends and cannot overwrite new text", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const browser = await chromium.launch({ channel: "msedge" });
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  let core = await serve(box, env);
  try {
    const open = async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(6000);
      await page.goto(core.open);
      await page.getByRole("button", {name:"Chat without a folder"}).click();
      await page.locator(".saved-draft summary").click();
      return page;
    };
    const first = await open();
    const url = "/api/drafts/home";
    const original = await core.json(url);
    await first.getByLabel("Chat message").fill("/workflow do not run");
    expect((await core.json(url)).text).toBe("");
    await first.getByRole("button", {name:"Save draft locally"}).click();
    await first.locator(".saved-draft pre").waitFor();
    const stale = await core.api(url, { method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({...original, text:"stale"}) });
    expect(stale.status).toBe(409);
    await first.close();
    await core.stop();
    core = await serve(box, env);
    const page = await open();
    const input = page.getByLabel("Chat message");
    const restore = page.getByRole("button", {name:"Restore into empty message"});
    await input.fill("a newer message");
    expect(await restore.isDisabled()).toBe(true);
    await input.fill("");
    await restore.click();
    expect(await input.inputValue()).toBe("/workflow do not run");
    await page.getByRole("button", {name:"Remove saved draft"}).click();
    await restore.waitFor({state:"hidden"});
    expect((await core.json(url)).text).toBe("");
    expect(fake.requests).toHaveLength(0);
    expect(box.records()).toHaveLength(0);
  } finally { await browser.close(); await core.stop(); await fake.stop(); box.cleanup(); }
}, 35000);
