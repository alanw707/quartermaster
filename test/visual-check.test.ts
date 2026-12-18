import {afterEach,beforeEach,test,expect} from "bun:test";
import {mkdirSync, copyFileSync, existsSync, readdirSync} from "node:fs";
import {sandbox, type Sandbox} from "./harness.ts";
import {join} from "node:path";
import {runVisual} from "../src/browser/visual.ts";
import {SessionBrowser,fillPlainText,sharedEdges} from "../src/browser/session-browser.ts";
import {FileOutputStore} from "../src/context/output-store.ts";
import {checkListProblem,filledCheck} from "../src/checks/config.ts";
import {turnHeads} from "../src/inspect.ts";

// These checks call the browser directly in the test process. Subprocess
// environment overrides alone would leave Edge profiles in the user's home.
let box: Sandbox;
let originalHome: string | undefined;
beforeEach(() => {
  box = sandbox();
  originalHome = process.env.QM_HOME;
  process.env.QM_HOME = box.home;
});
afterEach(() => {
  if (originalHome === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = originalHome;
  box.cleanup();
});

test("workflow instructions appear in the Inspector when there is no typed message",()=>{
  expect(turnHeads([{type:"user_message",by:"workflow",workflow:{name:"Build",stage:"Review"}}] as any)).toEqual([{turn:1,message:"Workflow Build · Review"}]);
});

test("visual checks reject ambiguous commands, unsafe baseline paths and bad thresholds",()=>{
  const check={name:"Save",kind:"visual",url:"http://localhost:4000",baseline:"save.png"};
  expect(checkListProblem([check])).toBeUndefined();
  for (const extra of [{baseline:"../outside.png"},{threshold:2},{command:"echo broken"},{steps:[{action:"type"}]}]) expect(checkListProblem([{...check,...extra}])).toBeDefined();
});

test("visual check catches a broken button and a shifted layout, saves evidence, and passes after repair",async()=>{
  const root=box.work;
  const dir=join(root,"out");
  const store=new FileOutputStore(dir);
  const base=join(root,".quartermaster","visual");
  mkdirSync(base,{recursive:true});
  let broken=false,shift=0;
  const app=Bun.serve({port:0,hostname:"127.0.0.1",fetch:()=>new Response(
    '<button style="margin-left:'+shift+'px" onclick="'+(broken?"console.error(123)":"this.textContent=\'Saved\'")+'">Save</button>',
    {headers:{"content-type":"text/html"}})});
  try{
    const spec={name:"Save",kind:"visual",url:app.url.href,steps:[{action:"click",selector:"button"}],expectText:"Saved",viewport:{width:480,height:320}};
    const seed=await runVisual(filledCheck(spec),root,{dir,store});
    expect(seed.output).toBe("Visual check passed.");
    // The check's Edge is shut with it, and no profile folder is written (a context per session, in memory).
    expect(sharedEdges()).toEqual({});
    expect(existsSync(join(box.home, "browser-profiles"))).toBe(false);
    copyFileSync(seed.visual!.actual!.path,join(base,"saved.png"));
    const check=filledCheck({...spec,baseline:"saved.png",threshold:0.0001});
    broken=true;
    const failed=await runVisual(check,root,{dir,store});
    expect(failed.exitCode).toBe(1);
    expect(failed.output).toContain("Expected visible text");
    expect(failed.visual!.console.some(e=>e.text==="123")).toBe(true);
    broken=false;
    shift=120;
    const moved=await runVisual(check,root,{dir,store});
    expect(moved.output).toContain("Changed pixels");
    expect(moved.visual!.expected!.sha256).not.toBe(moved.visual!.actual!.sha256);
    shift=0;
    const fixed=await runVisual(check,root,{dir,store});
    expect(fixed.exitCode).toBe(0);
    expect(fixed.visual!.difference).toBe(0);
  }finally{app.stop(true);store.close();}
},60000);

test("stopping a visual check waits for its Edge to shut", async () => {
  const dir = join(box.work, "out");
  const store = new FileOutputStore(dir);
  const stop = new AbortController();
  const app = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: () => {
      stop.abort();
      return new Response("Interrupted during navigation");
    },
  });
  try {
    const check = filledCheck({ name: "Cancel", kind: "visual", url: app.url.href, expectText: "Saved" });
    const result = await runVisual(check, box.work, { dir, store, signal: stop.signal });
    expect(result.interrupted).toBe(true);
    expect(result.exitCode).toBeUndefined();
    expect(result.visual?.cleanupMs).toBeGreaterThanOrEqual(0);
    expect(sharedEdges()).toEqual({});
    expect(existsSync(join(box.home, "browser-profiles"))).toBe(false);
  } finally {
    app.stop(true);
    store.close();
  }
}, 30000);

test("refuses credential entry and unapproved links and redirects before reaching another server",async()=>{
  let visits=0;
  const other=Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>{visits++;return new Response("different");}});
  const app=Bun.serve({hostname:"127.0.0.1",port:0,fetch:req=>req.url.endsWith("/go")?Response.redirect(other.url.href):new Response('<input type=password><a href="'+other.url.href+'">leave</a>',{headers:{"content-type":"text/html"}})});
  const refused:string[]=[];
  const session=new SessionBrowser({sessionId:"origins",origins:[app.url.origin],onRefused:url=>refused.push(url)});
  try{
    await session.open(app.url.href);
    const page=await session.page();
    await expect(fillPlainText(page.locator("input"),"fake")).rejects.toThrow("Credentials");
    await page.locator("a").click({timeout:3000}).catch(()=>{});
    await expect(session.open(app.url.href+"go")).rejects.toThrow();
    expect(refused).toContain(other.url.href);
    expect(visits).toBe(0);
  }finally{await session.close();app.stop(true);other.stop(true);}
},30000);
