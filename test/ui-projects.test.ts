import { test, expect } from "bun:test";
import { chromium } from "playwright-core";
import { join } from "node:path";
import { mkdirSync, existsSync } from "node:fs";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

test("a story can precede two folders, link an unsent draft, survive a restart and unlink safely", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const second = join(box.work, "second");
  mkdirSync(second);
  let core = await serve(box, {QM_ANTHROPIC_BASE_URL: fake.url});
  const browser = await chromium.launch({channel:"msedge"});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    const button = (name:string) => page.getByRole("button", {name, exact:true});
    const navigate = async (name:string) => {
      await button("App menu").click();
      await page.locator("#app-menu").getByRole("link", {name, exact:true}).click();
    };
    await page.goto(core.open);
    await navigate("Projects");
    await page.getByLabel("Project name").fill("Payments");
    await button("Create project").click();
    await page.getByLabel("Story", {exact:true}).fill("Review the billing API");
    await page.getByLabel("Source", {exact:true}).fill("billing-123");
    await page.getByLabel("Project name").fill("Support");
    await button("Create project").click();
    const project = page.getByLabel("Project", {exact:true});
    await project.locator("option", {hasText:"Support"}).waitFor({state:"attached"});
    expect(await page.getByLabel("Story", {exact:true}).inputValue()).toBe("");
    await project.selectOption({label:"Payments"});
    expect(await page.getByLabel("Source", {exact:true}).inputValue()).toBe("billing-123");
    const revision = (await core.json("/api/projects")).revision;
    const concurrent = await core.api("/api/projects", {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({action:"create", revision, name:"Partner"})});
    expect(concurrent.ok).toBe(true);
    await button("Add story").click();
    await button("Refresh projects and keep drafts").click();
    await project.locator("option", {hasText:"Partner"}).waitFor({state:"attached"});
    expect(await page.getByLabel("Story", {exact:true}).inputValue()).toBe("Review the billing API");
    await button("Add story").click();
    await page.getByText("Review the billing API",{exact:true}).waitFor();
    for (const path of [box.work,second]) {
      await page.getByLabel("Folder path").fill(path);
      await button("Link folder").click();
      await button("Work in " + path).waitFor();
    }
    await button("Work in " + second).click();
    await page.getByLabel("Project folder", {exact:true}).waitFor();
    expect(await page.getByLabel("Project folder", {exact:true}).inputValue()).toBe(second);
    await button("Start").click();
    await page.locator("#composer textarea").waitFor();
    expect(await page.locator("#composer textarea").inputValue()).toBe("Review the billing API");
    expect(fake.requests.length).toBe(0);
    await navigate("Storage & maintenance");
    await page.getByLabel(/Show ended conversations/).selectOption("30");
    await page.getByText(/session records ·/).waitFor();
    await page.close();
    await core.stop();
    core = await serve(box);
    const state = await core.json("/api/projects");
    const p = state.projects.find((item: {name:string}) => item.name === "Payments");
    expect(p.folders).toEqual([box.work,second]);
    expect(p.stories[0].sessions).toHaveLength(1);
    const remove = () => core.api("/api/projects", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"unlink",path:second,project:p.id,revision:state.revision})});
    expect((await remove()).ok).toBe(true);
    expect((await remove()).status).toBe(409);
    expect(existsSync(second)).toBe(true);
    expect(box.records()).toHaveLength(1);
    expect((await core.json("/api/sidebar")).archiveDays).toBe(30);
  } finally { await browser.close(); await core.stop(); await fake.stop(); box.cleanup(); }
}, 40000);
