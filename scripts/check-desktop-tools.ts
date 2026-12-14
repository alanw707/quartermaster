/** Windows-only. Point QM_CLI at the built pair. Uses an isolated profile and loopback fixtures. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox } from "../test/harness.ts";
import { screenshot } from "../test/chat-image-fixture.ts";
import { desktopFixture } from "./desktop-fixtures.ts";

const box = sandbox();
const fixture = desktopFixture(box);
let externalOpened=false;
const site = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch(req) {
    if (new URL(req.url).pathname === "/external-test") {
      externalOpened=true;
      return new Response(null,{status:204});
    }
    const next = new URL(req.url).pathname === "/next";
    return new Response(next ? "<h1>Second page</h1>" : '<h1>Local preview</h1><a href="/next">Continue</a>', {
      headers: {"content-type":"text/html", "x-frame-options":"DENY"},
    });
  },
});
try {
  writeFileSync(join(box.work,"guide.md"), "# Preview notes\n\nThe **local** project.");
  writeFileSync(join(box.work,"photo.png"), screenshot);
  if (process.env.QM_TEST_VIDEO) writeFileSync(join(box.work,"movie.mp4"), readFileSync(process.env.QM_TEST_VIDEO));
  const {page,stop} = await fixture.launch();
  try {
    page.setDefaultTimeout(10000);
    const button = (name:string) => page.getByRole("button",{name,exact:true});
    const nav = (name:string) => page.locator("#sidebar").getByRole("link",{name,exact:true}).click();
    const shot = async (name:string) => {
      if (process.env.QM_TOOL_SHOTS) await page.screenshot({path:join(process.env.QM_TOOL_SHOTS,name+".png")});
    };
    const errors:string[]=[];
    page.on("pageerror", err=>errors.push(err.message));
    await nav("Providers");
    await fixture.login(page);
    await nav("New session");
    await page.getByLabel("Project folder",{exact:true}).fill(box.work);
    await fixture.select(page);
    await button("Start").click();
    await page.locator("#composer").waitFor();
    await button("Tools panel").click();
    await button("Browser").click();
    const file = (name:string) => page.locator(".file-list").getByText(name,{exact:true}).click();
    await file("guide.md");
    await page.getByRole("heading",{name:"Preview notes"}).waitFor();
    await shot("markdown");
    await button("Project files").click();
    await file("photo.png");
    await page.locator(".file-preview img").evaluate(async el => {await (el as any).decode();});
    if (process.env.QM_TEST_VIDEO) {
      await button("Project files").click();
      await file("movie.mp4");
      const video = page.locator(".file-preview video");
      await video.evaluate(async el => {
        const media=el as any;
        media.muted=true;
        await media.play();
      });
      await page.waitForFunction(() => (globalThis as any).document.querySelector("video")?.currentTime > .05);
      console.log("Video playback passed");
    }
    await button("Close tools").click();
    fixture.server.script({chunks:["[Project guide](guide.md) · [Local website]("+site.url.href+")"+(process.env.QM_TEST_EXTERNAL ? " · [External test]("+site.url.href+"external-test)" : "")]});
    const composer=page.locator("#composer textarea");
    await composer.fill("Show project links");
    await composer.press("Enter");
    await page.getByRole("link",{name:"Project guide"}).click();
    await page.getByRole("heading",{name:"Preview notes"}).waitFor();
    if (process.env.QM_TEST_EXTERNAL) {
      assert(!externalOpened);
      await page.getByRole("button",{name:"Open in external browser · "+site.url.href+"external-test", exact:true}).click();
      for(let n=0; n<80 && !externalOpened; n++) await Bun.sleep(100);
      assert(externalOpened,"Default browser did not request the loopback URL");
      console.log("External browser handoff passed");
    }
    await composer.fill("Saved draft");
    await page.getByRole("link",{name:"Local website"}).click();
    assert.equal(await composer.inputValue(),"Saved draft");
    await page.locator("#drawer").getByRole("button",{name:"Open in external browser"}).waitFor();
    const child = () => page.context().pages().find(p=>p.url().startsWith(site.url.origin));
    for (let n=0; n<60 && !child(); n++) await Bun.sleep(100);
    const web=child();
    assert(web, await page.locator(".project-browser").innerText());
    await web.getByText("Local preview").waitFor();
    await button("Find a tool or shortcut").click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({state:"hidden"});
    const width=await web.evaluate(()=>(globalThis as any).innerWidth);
    await button("Maximize panel").click();
    await web.waitForFunction(w=>(globalThis as any).innerWidth>w+100,width);
    await web.getByText("Continue").click();
    await web.getByText("Second page").waitFor();
    await button("Back").click();
    await web.getByText("Local preview").waitFor();
    await button("Forward").click();
    await web.getByText("Second page").waitFor();
    await button("Restore panel").click();
    await web.waitForFunction(w=>Math.abs((globalThis as any).innerWidth-w)<4,width);
    // A website, even another loopback host, has no desktop command grants.
    assert(await web.evaluate(async () => {
      const bridge = (globalThis as any).__TAURI_INTERNALS__;
      if (!bridge) return true;
      try { await bridge.invoke("terminal",{action:"stop",id:"test",token:"wrong"}); return false; }
      catch { return true; }
    }));
    console.log("Web navigation, maximize, restore and isolation passed");
    await button("Terminal").click();
    await button("Start terminal").click();
    const shell=page.locator(".terminal-surface .xterm textarea");
    await shell.waitFor({state:"attached"});
    const send = async (text:string) => {
      await shell.focus();
      await page.keyboard.type(text,{delay:8});
      await page.keyboard.press("Enter");
    };
    await shell.focus();
    await page.keyboard.press("F1");
    await page.getByLabel("Search tools by task").waitFor();
    await page.keyboard.press("Escape");
    await send("$qmCheck = 42");
    await button("Close tools").click();
    await page.locator("#drawer-toggle .shell-dot").waitFor();
    await button("Tools panel").click();
    await button("Browser").click();
    await button("Terminal").click();
    await send("Set-Content -Path proof.txt -Value $qmCheck");
    const proof=join(box.work,"proof.txt");
    for (let n=0;n<60&&!existsSync(proof);n++) await Bun.sleep(100);
    assert.equal(readFileSync(proof,"utf8").trim(),"42");
    await shot("shell");
    await page.locator(".shell-dot").waitFor();
    await send("exit");
    await button("Restart terminal").click();
    await page.locator(".shell-dot").waitFor();
    await button("End terminal").click();
    await button("Cancel").click();
    await button("End terminal").click();
    await button("End").click();
    await button("Start terminal").waitFor();
    assert.deepEqual(errors,[]);
    console.log("Terminal state, working folder, confirmation and shutdown passed");
  } finally { await stop(); }
} finally {
  site.stop(true);
  await fixture.stop();
  box.cleanup();
}
