import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { eventually, sandbox, serve, type Served } from "./harness.ts";

test("Command center keeps the draft and earlier conversation during a live handoff", async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  const box = sandbox(), fake = startFakeProvider(60);
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    for (const args of [["init", "-q", "-b", "main"], ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "base"]])
      expect(Bun.spawnSync(["git", "-C", box.work, ...args]).exitCode).toBe(0);
    fake.script(
      { chunks: ["Here is the earlier review.\n\n" + "A paragraph of notes about the release.\n\n".repeat(90) + "End of earlier review."] },
      { chunks: [], toolUse: { id: "pass", name: "delegate", input: { jobs: [{ agent: "editor", access: "write", brief: "Check status" }] } } },
      { chunks: ["Checking"], holdLast: true, toolUse: { id: "write", name: "write", input: { path: "status.txt", content: "done" } } },
      { chunks: ["I can respond now."] },
      { chunks: ["Finished checking."] },
      { chunks: ["Status received."] },
    );
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(9000);
    await page.goto(core.open);
    await page.getByRole("button", { name: "App menu" }).click();
    await page.getByRole("link", { name: "Command center" }).press("Enter");
    await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work, mode: "lead" }) });
    await page.getByRole("button", { name: "Continue conversation" }).click();
    const field = page.locator(".cc #field-message");
    await field.fill("Read the release notes");
    await field.press("Enter");
    await page.locator(".cc-thread").getByText("End of earlier review.", { exact: true }).waitFor();
    await field.fill("Look up status");
    await field.press("Enter");
    const transfer = page.getByRole("button", { name: "Hand off now" });
    await transfer.waitFor();
    const activity = page.locator(".cc-activity");
    await activity.getByText(/Working [0-9]+s/).waitFor();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const globe = page.locator(".cc-globe");
    await page.locator(".cc-core").getByText(/1 session.*1 subagent/).waitFor();
    expect(await globe.getAttribute("data-lights")).toBe("2");
    expect(await globe.evaluate(el => el.getAnimations({subtree:true}).length)).toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await globe.evaluate(el => el.getAnimations({subtree:true}).filter((a: object) => "animationName" in a).length)).toBe(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await field.fill("What's running?");
    await page.getByRole("button", { name: "Show here" }).click();
    const answer = page.getByRole("region", { name: "Local answer" });
    await answer.getByText("Running now").waitFor();
    expect(await answer.getByRole("button").count()).toBeGreaterThan(1);
    expect(fake.requests.length).toBe(3);
    await answer.getByRole("button", { name: "Dismiss local answer" }).click();
    await field.fill("Can you respond now?");
    await transfer.click();
    await page.locator(".cc-thread .conversation-history").getByText("Look up status").waitFor({state:"attached"});
    await eventually("restored conversation follows the latest message", () => page.locator(".cc-thread").evaluate(thread =>
      thread.scrollHeight - thread.clientHeight - thread.scrollTop < 2));
    expect(await field.inputValue()).toBe("Can you respond now?");
    expect(fake.requests).toHaveLength(3);
    const overflow = await page.locator(".cc-thread").evaluate(thread => {
      const outer = thread.closest("#view")!;
      outer.scrollTop = outer.scrollHeight;
      return { outer: outer.scrollTop, extra: outer.scrollHeight - outer.clientHeight, inner: thread.scrollHeight > thread.clientHeight };
    });
    expect(overflow).toEqual({outer: 0, extra: 0, inner: true});
    await field.press("Control+Enter");
    await page.locator(".cc-thread").getByText("I can respond now.").waitFor();
    const thread = page.locator(".cc-thread");
    await thread.evaluate(el => { el.scrollTop = 0; });
    await thread.getByText("Read the release notes", { exact: true }).waitFor();
    await field.fill("Keep this draft");
    fake.release();
    const prompt = page.locator(".cc .item.prompt");
    await prompt.getByRole("button", { name: "Deny" }).click();
    await prompt.waitFor({ state: "detached" });
    expect(await field.inputValue()).toBe("Keep this draft");
    await page.locator(".cc-thread").getByText("Status received.").waitFor();
    await activity.waitFor({ state: "detached" });
    expect(await thread.evaluate(el => el.scrollTop)).toBe(0);
    expect(fake.requests).toHaveLength(6);
  } finally {
    fake.release();
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);

test("Command center follows real sessions, preserves drafts and panel visibility, and watches without inference", async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  const box = sandbox();
  const fake = startFakeProvider();
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script({ chunks: ["Build checked."], usage: { input: 100, output: 20 } });
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(core.open);
    const center = async () => {
      await page.getByRole("button", { name: "App menu" }).click();
      await page.getByRole("link", { name: "Command center" }).press("Enter");
    };
    await center();
    await page.getByText("Ready when you are", { exact: true }).waitFor();
    const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work }) });
    expect(response.status).toBe(201);
    await page.getByRole("button", { name: "Continue conversation" }).click();
    const field = page.locator(".cc #field-message");
    await field.fill("Check the build");
    const settings = page.getByRole("button", { name: /Model settings.*sonnet/i });
    await settings.waitFor();
    expect(await page.locator(".cc .composer-box").evaluate(el => el.clientHeight)).toBeLessThan(72);
    await settings.click();
    await page.locator(".cc .model-button").waitFor();
    await settings.click();
    expect(await page.locator(".cc .model-button").count()).toBe(0);
    expect(await field.inputValue()).toBe("Check the build");
    expect(fake.requests.length).toBe(0);
    await field.press("Enter");
    await page.locator(".cc-thread").getByText("Build checked.").waitFor();
    await page.locator('.cc-usage[title^="120 tokens"]').waitFor();
    await field.fill("How many tokens did I use today?");
    await field.press("Enter");
    const answer = page.getByRole("region", { name: "Local answer" });
    await answer.getByText(/120 tokens from recorded turns/).waitFor();
    expect(fake.requests.length).toBe(1);
    await answer.getByRole("button", { name: "Dismiss local answer" }).click();
    await field.fill("Keep my draft");
    for (const width of [1440, 320, 1920]) {
      await page.setViewportSize({ width, height: 880 });
      await field.waitFor();
      expect(await page.locator(".cc").evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
    }
    const activity = page.getByRole("button", { name: "Focus", exact: true });
    expect(await activity.getAttribute("aria-pressed")).toBe("false");
    await page.locator(".cc-agents").waitFor();
    expect(await page.locator(".cc-feed").count()).toBe(0);
    await activity.press("Space");
    await page.locator(".cc-agents").waitFor({ state: "hidden" });
    await page.locator(".cc-top").getByText("Sessions").click();
    await center();
    await field.waitFor();
    expect(await field.inputValue()).toBe("Keep my draft");
    expect(await activity.getAttribute("aria-pressed")).toBe("true");
    expect(fake.requests.length).toBe(1);
    // The desktop reopens with its launch URL. The page removes the token on first load.
    await page.goto("about:blank");
    await page.goto(core.open);
    await center();
    expect(await activity.getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator(".cc-agents").count()).toBe(0);
    await activity.click();
    await page.getByRole("button", {name:"Timeline"}).click();
    expect(await page.locator(".cc-jobs").count()).toBe(0);
    await page.locator('.cc-usage[title^="120 tokens"]').waitFor();
    await page.locator(".cc-feed").getByText("Done", { exact: true }).waitFor();
    expect(fake.requests.length).toBe(1);
    const command = "Write-Output 'Show the actual command in full'";
    fake.script({ chunks: [], toolUse: { id: "ask", name: "shell", input: { command, summary: "Short summary" } } },
      { chunks: ["Permission declined."] });
    await page.getByRole("button", { name: "Continue conversation" }).click();
    await field.fill("Print a message");
    await field.press("Enter");
    const prompt = page.locator(".cc .item.prompt");
    await prompt.waitFor();
    expect(await prompt.textContent()).toContain(command);
    await field.fill("Keep this while I decide");
    await prompt.getByRole("button", { name: "Deny" }).click();
    await page.locator(".cc-thread").getByText("Permission declined.").waitFor();
    expect(await field.inputValue()).toBe("Keep this while I decide");
    expect(await prompt.count()).toBe(0);
    // A second conversation in this project can ask without stealing the draft.
    const other = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work }) });
    const { id } = await other.json() as { id: string };
    fake.script({ chunks: [], toolUse: { id: "another", name: "shell", input: { command: "echo another", summary: "Another check" } } });
    await core.api("/api/sessions/" + id + "/messages", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Check another task" }) });
    await prompt.getByText("echo another", { exact: false }).first().waitFor();
    expect(await field.inputValue()).toBe("Keep this while I decide");
    const third = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work }) });
    const thirdId = (await third.json() as { id: string }).id;
    fake.script({ chunks: [], toolUse: { id: "third", name: "shell", input: { command: "echo third", summary: "Third check" } } },
      { chunks: ["Skipped third."] }, { chunks: ["Skipped second."] });
    await core.api("/api/sessions/" + thirdId + "/messages", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Third job" }) });
    await page.locator(".cc-core").getByText(/2 need you/).waitFor();
    expect(await prompt.count()).toBe(1);
    await page.locator(".cc-attention").getByRole("button", { name: /Third job/ }).click();
    await prompt.getByText("echo third", { exact: false }).first().waitFor();
    expect(await field.inputValue()).toBe("Keep this while I decide");
    expect(await prompt.count()).toBe(1);
    await prompt.getByRole("button", { name: "Deny" }).click();
    await prompt.getByText("echo another", { exact: false }).first().waitFor();
    await page.locator(".cc-thread").getByText("Third job · Denied").waitFor();
    expect(await field.inputValue()).toBe("Keep this while I decide");
    await prompt.getByRole("button", { name: "Deny" }).click();
    await prompt.waitFor({ state: "detached" });
    expect(await field.inputValue()).toBe("Keep this while I decide");
    fake.script({ chunks: [], status: 400, errorMessage: "Example request rejected" });
    await field.fill("Check my fixtures");
    await field.press("Enter");
    const failure = page.locator(".cc-failure").last();
    await failure.getByText(/Example request rejected/).waitFor();
    const requests = fake.requests.length;
    await failure.getByRole("button", { name: "Edit request" }).click();
    expect(await field.inputValue()).toBe("Check my fixtures");
    expect(fake.requests.length).toBe(requests);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);

test("one desktop lead directs another project with consent and keeps the same draft for its approvals", async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  const box = sandbox(), fake = startFakeProvider();
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const post = async (path: string, body: object) => {
      const response = await core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) throw Error(await response.text());
      return await response.json() as { id: string };
    };
    const settings = { provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask" };
    const lead = await post("/api/sessions", { ...settings, cwd: box.work, mode: "lead" });
    const cwd = (await import("node:path")).join(box.work, "Second");
    (await import("node:fs")).mkdirSync(cwd);
    const other = await post("/api/sessions", { ...settings, cwd });
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.addInitScript("window.__TAURI_INTERNALS__ = { invoke: async () => null }");
    await page.goto(core.open);
    await page.locator(".cc-home").waitFor();
    const field = page.locator(".cc #field-message");
    const call = (id: string, input: Record<string,string | boolean>) => ({ chunks: [], toolUse: { id, name: "coordinate", input } });
    const send = { action: "send", target: other.id, message: "Check the build" };
    fake.script(call("listing", {action: "list"}), call("refusal", send), { chunks: ["Left it alone."] });
    await field.fill("Check with the second project");
    await field.press("Enter");
    const decision = page.getByRole("dialog");
    await decision.getByText("Send to Second?").waitFor();
    expect(JSON.stringify(fake.requests[1])).toContain(other.id);
    expect(JSON.stringify(fake.requests[1])).not.toContain(lead.id);
    await decision.getByRole("button", { name: "No", exact: true }).click();
    await page.locator(".cc-thread").getByText("Left it alone.").waitFor();
    expect(fake.requests).toHaveLength(3);
    fake.script(call("dispatch", send), {chunks: ["Sent."]}, {chunks: ["Sent."]});
    await field.fill("Go ahead");
    await field.press("Enter");
    await decision.getByText("Send to Second?").waitFor();
    await decision.getByRole("button", { name: "Yes" }).click();
    await page.locator(".cc-thread").getByText("Sent.", {exact:true}).waitFor();
    await page.locator(".cc-assigned").getByRole("button", { name: /Second/ }).waitFor();
    expect(fake.requests).toHaveLength(6);
    fake.script(call("report", { action: "report", target: other.id }), {chunks: ["Report received."]});
    await field.fill("Read the other report");
    await field.press("Enter");
    await decision.getByText("Share this reply with Quartermaster?").waitFor();
    await decision.getByRole("button", { name: "Yes" }).click();
    await page.locator(".cc-thread").getByText("Report received.").waitFor();
    const marker = "Private reply withheld from the lead";
    fake.script({chunks:[marker]});
    await post("/api/sessions/" + other.id + "/messages", {text:"Review privately"});
    await eventually("peer completed", async () => {
      const peer = await core!.json("/api/sessions/" + other.id);
      return !peer.session.live.busy && JSON.stringify(peer.exchange).includes(marker);
    });
    fake.script(call("declined", {action:"report", target:other.id}), {chunks:["Not shared."]});
    await field.fill("Ask to read the private review");
    await field.press("Enter");
    await decision.getByText(marker, {exact:false}).waitFor();
    await decision.getByRole("button", {name:"No", exact:true}).click();
    await page.locator(".cc-thread").getByText("Not shared.", {exact:true}).waitFor();
    expect(await Bun.file((await import("node:path")).join(box.home, "sessions", lead.id + ".jsonl")).text()).not.toContain(marker);
    expect(JSON.stringify(fake.requests.at(-1))).not.toContain(marker);
    fake.script({chunks:["Holding"], holdLast:true});
    await post("/api/sessions/" + other.id + "/messages", {text:"Holding the build"});
    await eventually("other provider request", () => fake.requests.length === 12);
    fake.script(call("steer", { ...send, steer:true, message: "Prioritize lint" }),
      {match:"Holding the build", chunks:["Redirected."]}, {chunks:["Steered."]});
    await field.fill("Redirect the other project");
    await field.press("Enter");
    await decision.getByText("Steer Second?").waitFor();
    await decision.getByRole("button", { name: "Yes" }).click();
    await page.locator(".cc-thread").getByText("Steered.", {exact:true}).waitFor();
    await eventually("steer received before release", () => fake.requests.some(r =>
      JSON.stringify(r).includes("Holding the build") && JSON.stringify(r).includes("Prioritize lint")));
    fake.release();
    await page.locator(".cc-assigned").getByRole("button", { name: /Second.*Idle/ }).first().waitFor();
    await field.fill("Keep this in my main chat");
    fake.script({ chunks: [], toolUse: { id: "shell2", name: "shell", input: { command: "echo other", summary: "Other project" } } }, {chunks:["Denied."]});
    await post("/api/sessions/" + other.id + "/messages", {text:"Build in Second"});
    await page.locator(".cc-question", {hasText:"Second"}).waitFor();
    await page.locator(".cc .item.prompt").getByRole("button", {name:"Deny"}).click();
    expect(await field.inputValue()).toBe("Keep this in my main chat");
    await page.locator(".cc-thread").getByText("Report received.").waitFor();
  } finally {
    fake.release();
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);

test("Workspace opens conversation links, isolated prototypes and recorded diffs without losing the draft", async () => {
  const browser = await chromium.launch({channel:"msedge"});
  const box = sandbox(), fake = startFakeProvider();
  let core: Served | undefined;
  let hits = 0;
  const server = Bun.serve({hostname:"127.0.0.1",port:0,fetch:() => {
    hits++;
    return new Response("Interactive preview",{headers:{"content-type":"text/html"}});
  }});
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    const mockup = "<h1>Order preview</h1><script>document.body.innerHTML='Ran script'</script><img src='" + server.url + "'>";
    fake.script({chunks:[],toolUse:{id:"write",name:"write",input:{path:"sample.html",content:mockup}}},
      {chunks:["[Open sample](sample.html) or [Local app](" + server.url + ")\n\n```html\n<h1>Inline sample</h1>\n```"]});
    core = await serve(box,{QM_ANTHROPIC_BASE_URL:fake.url});
    const page = await browser.newPage({viewport:{width:1440,height:850}});
    page.setDefaultTimeout(7000);
    await page.goto(core.open);
    await page.getByRole("button",{name:"App menu"}).click();
    await page.getByRole("link",{name:"Command center"}).click();
    const response = await core.api("/api/sessions",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({provider:"anthropic",model:"claude-sonnet-4-5",permissionLevel:"yolo",cwd:box.work})});
    expect(response.status).toBe(201);
    await page.getByRole("button",{name:"Continue conversation"}).click();
    const field = page.locator(".cc #field-message"), panel = page.locator("#workspace");
    await field.fill("Build a prototype");
    await field.press("Enter");
    const link = page.getByRole("link",{name:"Open sample"});
    await link.waitFor();
    expect(await panel.count()).toBe(0);
    await field.fill("Keep this draft");
    await link.click();
    const frame = page.frameLocator("#workspace iframe");
    await frame.getByText("Order preview").waitFor();
    expect(hits).toBe(0);
    expect(await page.locator(".cc-agents").count()).toBe(0);
    const width = await panel.evaluate(el => el.clientWidth);
    await page.getByRole("separator",{name:"Resize tools"}).press("ArrowLeft");
    expect(await panel.evaluate(el => el.clientWidth)).toBeGreaterThan(width);
    await page.getByText("Preview prototype",{exact:true}).click();
    await frame.getByText("Inline sample").waitFor();
    await panel.getByRole("button",{name:"Changes",exact:true}).click();
    await panel.locator(".changes-file[data-path='sample.html']").waitFor();
    expect(await panel.innerText()).toContain("Order preview");
    await panel.getByRole("button",{name:"Expand workspace"}).click();
    expect(await field.isVisible()).toBe(false);
    await panel.getByRole("button",{name:"Restore split view"}).click();
    await page.getByRole("link",{name:"Local app"}).click();
    await frame.getByText("Interactive preview").waitFor();
    await page.setViewportSize({width:360,height:780});
    expect(await panel.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.getByRole("button",{name:"Close workspace"}).click();
    expect(await field.inputValue()).toBe("Keep this draft");
    expect(await panel.count()).toBe(0);
    expect(fake.requests.length).toBe(2);
  } finally {
    server.stop(true);
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 45000);
