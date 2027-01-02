import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve } from "./harness.ts";

test("starting another Quartermaster resets the chat and both leads can discover each other", async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  const box = sandbox(), fake = startFakeProvider();
  await box.run(["login","anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_SUGGESTIONS: "0" });
  try {
    const first = await (await core.api("/api/sessions", { method: "POST", headers: {"content-type":"application/json"},
      body: JSON.stringify({ provider:"anthropic", model:"claude-sonnet-4-5", permissionLevel:"ask", cwd:box.work, mode:"lead" }) })).json() as {id:string};
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.addInitScript("window.__TAURI_INTERNALS__ = { invoke: async () => null }");
    await page.goto(core.open);
    const field = page.locator(".cc #field-message");
    await field.fill("Old unsent draft");
    await page.getByRole("button",{name:"Sessions",exact:true}).click();
    await page.getByRole("link",{name:"New session"}).click();
    await page.locator('select[name="bot"]').selectOption("quartermaster");
    await page.locator('input[name="cwd"]').fill(box.work);
    const created = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/api/sessions"));
    await page.locator('#new-session-form button[type="submit"]').click();
    const second = await (await created).json();
    expect(second.id).toBeTruthy();
    expect(second.id).not.toBe(first.id);
    const chats = page.getByLabel("Quartermaster chats");
    await chats.waitFor();
    expect(await chats.inputValue()).toBe(second.id);
    await page.setViewportSize({width:320,height:640});
    await eventually("two chat controls leave space for the composer", () => page.locator(".cc #composer").evaluate(el =>
      el.getBoundingClientRect().bottom <= 641 && el.getBoundingClientRect().right <= 321));
    await page.setViewportSize({width:1280,height:800});
    expect(await field.inputValue()).toBe("");
    const list = (id:string) => ({ chunks: [], toolUse: { id, name: "coordinate", input: {action:"list"} } });
    fake.script(list("check"), {chunks:["Second reply"]}, list("other"), {chunks:["First reply"]});
    await field.fill("List peers");
    await field.press("Enter");
    await page.locator(".cc-thread").getByText("Second reply").waitFor();
    expect(JSON.stringify(fake.requests[1])).toContain(first.id);
    await chats.selectOption(first.id);
    await page.locator(".cc-thread").getByText("Second reply").waitFor({state:"hidden"});
    expect(await field.inputValue()).toBe("Old unsent draft");
    await field.fill("Which chats?");
    await field.press("Enter");
    await page.locator(".cc-thread").getByText("First reply").waitFor();
    expect(JSON.stringify(fake.requests[3])).toContain(second.id);
    await page.getByRole("button",{name:"New chat",exact:true}).click();
    expect(await page.locator("#first-message").inputValue()).toBe("");
  } finally {
    await browser.close();
    await core.stop();
    await fake.stop();
    box.cleanup();
  }
}, 45000);
