import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * Steering and follow-ups in the app (milestone five, ticket 05), driven in
 * the installed Edge through Playwright against the real `qm serve` with the
 * fake provider: while a turn runs, Enter queues a follow-up and Ctrl+Enter steers.
 * Queued messages can be edited, promoted or removed. Stop
 * hands the queue back to the composer.
 *
 * `bun run test:ui` runs these with the other page tests.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  page = await browser.newPage();
});

afterEach(async () => {
  fake.release();
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

/** The core, the page on it, and a live session started through the API, open in its tab. */
async function openLive(permissionLevel = "allow-edits"): Promise<string> {
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel }),
  });
  expect(response.status).toBe(201);
  const id = ((await response.json()) as any).id;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();
  await composer().waitFor();
  return id;
}

const composer = () => page.getByRole("textbox", { name: "Message", exact: true });
const chips = () => page.locator("#queue .chip");
const lastUserText = (n: number) => {
  const messages = fake.requests[n]!.json.messages as any[];
  const content = messages.at(-1).content;
  return typeof content === "string" ? content : content.map((part: any) => part.text).join("");
};

/** Type a message and press the key that sends or queues it. */
async function enter(text: string, key = "Enter") {
  await composer().click();
  await page.keyboard.type(text);
  await page.keyboard.press(key);
}

/** Wait until the chips read `texts`, in order. */
async function chipsRead(texts: string[]) {
  for (const deadline = Date.now() + 5_000; ; await Bun.sleep(25)) {
    const shown = await chips().locator(".chip-text").allTextContents();
    if (JSON.stringify(shown) === JSON.stringify(texts)) return;
    if (Date.now() > deadline) expect(shown).toEqual(texts);
  }
}

test("Steer interrupts an unfinished reply immediately and Queue stays editable", async () => {
  fake.script({ chunks: ["First ", "obsolete."], holdLast: true }, { chunks: ["Steered ", "reply."], holdLast: true }, { chunks: ["Follow-up reply."] });
  await openLive();
  await enter("start");
  await page.locator("#live").getByText("First").waitFor();
  await enter("look in lib");
  await chipsRead(["look in lib"]);
  expect(fake.requests).toHaveLength(1);
  await chips().getByRole("button", { name: "Steer now" }).click();
  await page.locator("#live").getByText("Steered", { exact: true }).waitFor({ timeout: 4500 });
  expect(fake.requests).toHaveLength(2);
  expect(await composer().inputValue()).toBe("");
  await enter("then write tests");
  await enter("drop this");
  await chipsRead(["then write tests", "drop this"]);
  expect(await chips().locator(".kind").allTextContents()).toEqual(["queued", "queued"]);
  await chips().getByRole("button", { name: "drop this", exact: true }).click();
  const edit = page.getByLabel("Edit queued message");
  await edit.fill("remove this");
  await edit.press("Enter");
  await chipsRead(["then write tests", "remove this"]);
  // × removes one.
  await page.getByRole("button", { name: "Remove queued message: remove this" }).click();
  await chipsRead(["then write tests"]);
  expect(fake.requests).toHaveLength(2);

  fake.release();
  await page.locator("#live").getByText("Follow-up reply.").waitFor();
  expect(await page.locator("#live").innerText()).not.toContain("obsolete.");
  expect(fake.requests).toHaveLength(3);
  expect(lastUserText(1)).toBe("look in lib");
  expect(lastUserText(2)).toBe("then write tests");
  expect(JSON.stringify(fake.requests.map((r) => r.json))).not.toContain("drop this");
  await chipsRead([]);
  // Each shows in the exchange as it was delivered, marked.
  const who = await page.locator("#live .item.user .who").allTextContents();
  expect(who).toEqual(["you", "you (steer)", "you (queued)"]);
}, 30_000);

test("Stop hands the queued messages back to the composer, after what is written there", async () => {
  fake.script({ chunks: ["Working ", "on it."], holdLast: true });
  const id = await openLive();

  await enter("start");
  await page.locator("#live").getByText("Working").waitFor();
  await enter("first steer");
  await enter("a follow-up");
  await chipsRead(["first steer", "a follow-up"]);
  await composer().click();
  await page.keyboard.type("half written");

  await page.getByRole("button", { name: "Interrupt" }).click();
  await chipsRead([]);
  for (const deadline = Date.now() + 5_000; (await composer().inputValue()) === "half written" && Date.now() < deadline; ) await Bun.sleep(25);
  expect(await composer().inputValue()).toBe("half written\n\nfirst steer\n\na follow-up");
  expect((await core!.json(`/api/sessions/${id}/requests`)).requests[0]).toMatchObject({ failed: false, interruption: "cancelled" });
  expect(fake.requests).toHaveLength(1);
}, 30_000);

test("with no turn running, Ctrl+Enter sends as Enter does", async () => {
  fake.script({ chunks: ["Sent."] });
  await openLive();

  await enter("hello", "Control+Enter");
  await page.locator("#live").getByText("Sent.").waitFor();
  expect(lastUserText(0)).toBe("hello");
  expect(await chips().count()).toBe(0);
}, 30_000);

for (const accepted of [true, false]) {
  test("typing during a delayed " + (accepted ? "queue acknowledgement" : "queue refusal") + " keeps the next draft separate", async () => {
    fake.script({ chunks: ["Working ", "on it."], holdLast: true });
    await openLive();
    await enter("start");
    await page.locator("#live").getByText("Working").waitFor();
    const gate = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    await page.route("**/queue", async route => {
      const response = accepted ? await route.fetch() : undefined;
      pending.resolve();
      await gate.promise;
      if (response) await route.fulfill({ response });
      else await route.fulfill({ status: 409, json: { error: "Queue refused this message" } });
    });
    const ack = page.waitForResponse(r => r.url().endsWith("/queue"));
    try {
      await enter("first message");
      await pending.promise;
      await composer().click();
      await page.keyboard.type("next draft");
      expect(await composer().inputValue()).toBe("next draft");
      await composer().press("Enter");
    } finally {
      gate.resolve();
      await ack;
    }
    if (accepted) {
      await chipsRead(["first message"]);
    } else {
      await page.getByText("Queue refused this message", { exact: true }).waitFor();
      expect(await chips().count()).toBe(0);
    }
    expect(await composer().inputValue()).toBe(accepted ? "next draft" : "first message\n\nnext draft");
    expect(fake.requests).toHaveLength(1);
  }, 30_000);
}

test("Queue waits but Steer reaches the model while the original shell is still running", async () => {
  // Output under the command as it runs: what this waits for.
  await Bun.write(box.home + "/config.json", JSON.stringify({ desktop: { autoCollapseOutput: false } }));
  fake.script(
    { chunks: [], toolUse: { id: "watch", name: "shell", input: { command: "echo watching; Start-Sleep 20", timeout: 60 } } },
    { chunks: ["Changed direction."] },
    { chunks: ["Now the queued task."] },
  );
  await openLive("yolo");
  await enter("watch it");
  await page.locator("#live .tool pre").filter({ hasText: "watching" }).first().waitFor({ timeout: 6000 });
  await enter("afterwards");
  await chipsRead(["afterwards"]);
  expect(fake.requests).toHaveLength(1);
  await enter("change course", "Control+Enter");
  await page.locator(".team-strip").waitFor({ timeout: 10_000 });
  await page.locator("#live").getByText("Now the queued task.").waitFor({ timeout: 10_000 });
  expect(lastUserText(1)).toContain("change course");
  expect(lastUserText(1)).not.toContain("afterwards");
  expect(lastUserText(2)).toContain("afterwards");
  const activity = page.getByRole("button", { name: /^Activity · 1 active/ });
  expect(await activity.innerText()).toMatch(/^1 command$/m);
  expect(await activity.innerText()).toContain("Wait 20 seconds");
  await activity.press("Enter");
  await page.locator(".team-map").getByText("Background command #1").waitFor({ timeout: 10_000 });
  expect(await page.locator(".activity-card").count()).toBe(0);
  expect(fake.requests).toHaveLength(3);
}, 30000);

test("the chief responds before a delegated worker finishes and receives its report exactly once", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "review", name: "delegate", input: { jobs: [{ brief: "Review the index" }] } } },
    { chunks: ["Reviewing ", "index complete."], holdLast: true },
    { chunks: ["I changed direction."] },
    { chunks: ["I have the report."] },
  );
  const id = await openLive();
  await enter("start review");
  await page.locator(".team-strip").getByText(/Writing/).filter({ visible: true }).waitFor({ timeout: 6000 });
  await enter("prioritize search", "Control+Enter");
  await page.locator("#live").getByText("I changed direction.").waitFor({ timeout: 4500 });
  expect(lastUserText(2)).toContain("prioritize search");
  const activity = page.getByRole("button", { name: /^Activity · 1 active/ });
  expect(await activity.count()).toBe(1);
  expect(await activity.innerText()).toMatch(/^1 worker$/m);
  expect(await activity.innerText()).toContain("Review the index");
  fake.release();
  await page.locator("#live").getByText("I have the report.").waitFor({ timeout: 6000 });
  expect(lastUserText(3)).toContain("index complete.");
  expect(fake.requests).toHaveLength(4);
  expect((await core!.json(`/api/sessions/${id}/combined`)).calls).toHaveLength(1);
}, 30000);

test("repeated steering keeps workers alive until Stop and returns queued text", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "review", name: "delegate", input: { jobs: [{ brief: "Review the menu" }] } } },
    { chunks: ["Inspecting ", "menu."], holdLast: true },
    { chunks: ["First redirect."] },
    { chunks: ["Second redirect."] },
    { chunks: ["Ready again."] },
  );
  await openLive();
  await enter("review");
  await page.locator(".team-strip").getByText(/Writing/).filter({ visible: true }).waitFor({ timeout: 6000 });
  await enter("wait for approval");
  await enter("focus on search", "Control+Enter");
  await page.locator("#live").getByText("First redirect.").waitFor({ timeout: 5000 });
  await enter("focus on accessibility", "Control+Enter");
  await page.locator("#live").getByText("Second redirect.").waitFor({ timeout: 5000 });
  await chipsRead(["wait for approval"]);
  await page.getByRole("button", { name: "Interrupt" }).click();
  await chipsRead([]);
  expect(await composer().inputValue()).toBe("wait for approval");
  fake.release();
  await composer().fill("try again");
  await composer().press("Enter");
  await page.locator("#live").getByText("Ready again.").waitFor({ timeout: 5000 });
  expect(fake.requests).toHaveLength(5);
  expect(lastUserText(4)).toBe("try again");
}, 30000);

test("Stop racing a delayed failed Send cannot leave an idle composer locked", async () => {
  const id = await openLive();
  const pending = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/messages", async route => {
    pending.resolve();
    await release.promise;
    await route.fulfill({ status: 503, json: { error: "Send unavailable" } });
  }, { times: 1 });
  try {
    await enter("keep this draft");
    await pending.promise;
    const answer = page.waitForResponse(r => r.url().endsWith("/interrupt"));
    await page.locator(".stop-turn").click();
    expect((await (await answer).json()).outcome).toBe("idle");
    await page.locator(`#sidebar [data-session="${id}"] .status`, { hasText: "idle" }).waitFor();
  } finally { release.resolve(); }
  await page.getByText("Send unavailable", {exact:false}).first().waitFor();
  expect(await composer().inputValue()).toBe("keep this draft");
  fake.script({ chunks: ["Back online."] });
  await composer().press("Enter");
  await page.getByText("Back online.", {exact:true}).waitFor({timeout:3000});
  expect(fake.requests).toHaveLength(1);
}, 20000);

test("a late idle response cannot release a newer Stop", async () => {
  await openLive();
  fake.script({ chunks: ["First", " done"], holdLast: true }, { chunks: ["Second", " done"], holdLast: true });
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let count = 0;
  await page.route("**/interrupt", async route => {
    if (++count === 1) {
      started.resolve();
      await first.promise;
      await route.fulfill({ json: { outcome: "idle" } });
    } else {
      await second.promise;
      await route.continue();
    }
  });
  const stop = page.locator(".stop-turn");
  try {
    await enter("one");
    await page.getByText("First", { exact: true }).waitFor();
    await stop.click();
    await started.promise;
    fake.release();
    await stop.waitFor({ state: "detached" });
    await enter("two");
    await page.getByText("Second", { exact: true }).waitFor();
    await stop.click();
    const answer = page.waitForResponse(r => r.url().endsWith("/interrupt"));
    first.resolve();
    await (await answer).finished();
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    expect(await page.locator(".stop-turn:disabled").count()).toBe(1);
  } finally {
    first.resolve();
    second.resolve();
  }
  await stop.waitFor({ state: "detached" });
}, 20000);

test("a missing heartbeat after simulated sleep refreshes the snapshot without sending the draft", async () => {
  await page.clock.install();
  const id = await openLive();
  await composer().fill("after wake");
  const snapshot = page.waitForResponse(r => r.url().endsWith(`/api/sessions/${id}/events`), { timeout: 5000 });
  await page.clock.fastForward(36_000);
  expect((await snapshot).status()).toBe(200);
  expect(await composer().inputValue()).toBe("after wake");
  expect(fake.requests).toHaveLength(0);
}, 15000);

test("a follow-up starting a worker keeps both visible commands until one finishes", async () => {
  const command = (id: string) => ({ chunks: [], toolUse: { id, name: "shell", input: {
    command: `while (-not (Test-Path '${id}.txt')) { Start-Sleep -Milliseconds 100 }`, timeout: 1,
  } } });
  fake.script(
    command("first"), command("second"), { chunks: ["Jobs started."] },
    { chunks: [], toolUse: { id: "review", name: "delegate", input: { jobs: [{ brief: "Review the index" }] } } },
    { chunks: ["Reviewing ", "done."], holdLast: true },
    { chunks: ["Review complete."] },
  );
  await openLive("yolo");
  await enter("start checks");
  await page.locator(".working-line.last").waitFor();
  const card = page.locator(".activity-card");
  const labels = card.locator(".activity-label");
  const before = await labels.allTextContents();
  expect(before).toHaveLength(2);
  await enter("also review the index");
  await card.filter({ hasText: "3 active" }).waitFor();
  expect(await labels.allTextContents()).toEqual(before);
  await Bun.write(`${box.work}/first.txt`, "done");
  await card.filter({ hasText: "Review the index" }).waitFor();
  expect(await labels.allTextContents()).toContain(before[1]!);
  await Bun.write(`${box.work}/second.txt`, "done");
  fake.release();
  await card.waitFor({ state: "detached" });
}, 30000);

test("Activity distinguishes a job wait from processing the completed result without steering", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "start", name: "shell", input: {
      command: "while (-not (Test-Path 'finish.txt')) { 'progress'; Start-Sleep -Milliseconds 500 }", timeout: 1,
    } } },
    { chunks: [], toolUse: { id: "poll", name: "job", input: { id: 1, wait: 240 } } },
    { chunks: ["Finished."], holdLast: true },
  );
  await openLive("yolo");
  await enter("run checks");

  const activity = page.locator(".activity-card");
  await activity.filter({ hasText: /\d+s · Waiting for command #1/ }).click();
  await page.locator(".team-map time[datetime]").first().waitFor({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await activity.waitFor();
  await Bun.write(`${box.work}/finish.txt`, "done");
  await page.getByText("Processing results…", {exact:true}).waitFor({ timeout: 5000 });
  expect(await activity.count()).toBe(0);
  fake.release();
  await page.locator(".working-line.last").waitFor();
  expect(fake.requests).toHaveLength(3);
}, 30000);

async function enableOutages() {
  await page.addInitScript(`{
    const fetch = window.fetch;
    window.fetch = async function(input, init) {
      if (input === "/api/live/events") {
        const drop = new AbortController();
        window.dropLiveStream = () => drop.abort(); if (window.pauseReconnect) await window.pauseReconnect;
        init = {...init, signal: AbortSignal.any([drop.signal, init.signal])};
      }
      return fetch.call(window, input, init);
    };
  }`);
}

test("disconnect during a steered reply restores the draft without repeating delivery", async () => {
  await enableOutages();
  fake.script({ chunks: ["First ", "obsolete."], holdLast: true }, { chunks: ["Steered ", "reply."], holdLast: true });
  await openLive();
  await enter("start");
  await page.locator("#live").getByText("First").waitFor();
  await enter("look in lib", "Control+Enter");
  await page.locator("#live").getByText("Steered", { exact: true }).waitFor();
  await composer().fill("next draft");
  await page.evaluate("window.pauseReconnect = new Promise(resolve => window.resumeStream = resolve); window.dropLiveStream()");
  const notice = page.getByText(/Reconnecting… Activity/).first();
  await notice.waitFor();
  await page.evaluate("window.resumeStream()");
  await notice.waitFor({ state: "hidden" });
  fake.release();
  await page.locator("#live").getByText("Steered reply.", { exact: true }).waitFor();
  expect(fake.requests).toHaveLength(2);
  expect(lastUserText(1)).toBe("look in lib");
  expect(await composer().inputValue()).toBe("next draft");
}, 30000);

test("separate stream outages recover more than three times without resending the turn", async () => {
  await enableOutages();
  fake.script({chunks:["Still working", " and done."], holdLast:true});
  const id = await openLive();
  await enter("begin");
  await page.getByText("Still working", {exact:true}).waitFor();
  await composer().fill("new draft");
  for (let i = 0; i < 4; i++) {
    const snapshot = page.waitForResponse(r => r.url().endsWith(`/api/sessions/${id}/events`), {timeout:3500});
    const reconnecting = page.getByText(/Reconnecting… Activity/);
    await page.evaluate("window.pauseReconnect = new Promise(resolve => window.resumeStream = resolve); window.dropLiveStream()");
    await reconnecting.waitFor({ timeout: 2000 });
    await page.evaluate("window.resumeStream()");
    expect((await snapshot).status()).toBe(200);
    await reconnecting.waitFor({ state: "hidden", timeout: 2500 });
    await page.getByText("Still working", {exact:true}).waitFor({timeout:2500});
    expect(await composer().inputValue()).toBe("new draft");
  }
  fake.release();
  await page.getByText("Still working and done.", {exact:true}).waitFor({timeout:3500});
  await page.locator(".working-line.last", {hasText:/Last turn/}).waitFor({timeout:3500});
  expect(fake.requests).toHaveLength(1);
  expect(await composer().inputValue()).toBe("new draft");
},30000);

test("Live activity persists through idle replies and a worker without moving the log or composer", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "slow", name: "shell", input: {
      command: "'47 pass'; '5 fail'; while (-not (Test-Path 'finish.txt')) { Start-Sleep -Milliseconds 100 }", timeout: 1,
    } } },
    { chunks: ["Tests started."] }, { chunks: ["Still checking."] }, { chunks: ["Another reply."] },
    { chunks: [], toolUse: { id: "review", name: "delegate", input: { jobs: [{ brief: "Review the index" }] } } },
    { chunks: ["Reviewing ", "done."], holdLast: true }, { chunks: ["Review complete."] },
  );
  await enableOutages();
  await openLive("yolo");
  const card = page.locator(".activity-card");
  const lane = page.locator(".activity-lane");
  const layout = () => lane.evaluate(el => {
    const doc = el.ownerDocument;
    const rect = (s: string) => doc.querySelector(s)!.getBoundingClientRect();
    return [rect(".exchange-pane").top, rect("#composer").top];
  });
  const before = await layout();
  // Nothing running: no space is kept for it.
  expect(await lane.isVisible()).toBe(false);
  await enter("run checks");
  await page.getByText("Tests started.", { exact: true }).waitFor();
  const job = card.locator('[data-task="job-1"]');
  await job.filter({ hasText: /47 passed · 5 failed · Last output/ }).waitFor({ timeout: 4000 });
  expect(await layout()).toEqual(before);
  const node = await job.elementHandle();
  const age = await job.locator(".activity-progress").innerText();
  await page.evaluate("window.pauseReconnect = new Promise(resolve => window.resumeStream = resolve); window.dropLiveStream()");
  const offline = card.getByText(/Reconnecting… Activity/);
  await offline.waitFor({ timeout: 3500 });
  expect(await job.locator(".activity-label").evaluate(el => el.ownerDocument.defaultView!.getComputedStyle(el).animationName)).toBe("none");
  expect(await job.innerText()).toContain("47 passed");
  await page.evaluate("window.resumeStream()");
  await offline.waitFor({ state: "hidden", timeout: 4000 });
  for (const reply of ["Still checking.", "Another reply."]) {
    await enter("status?");
    await page.getByText(reply, { exact: true }).waitFor();
    expect(await node!.evaluate(el => el.isConnected)).toBe(true);
    expect(await job.innerText()).toContain("47 passed");
  }
  await enter("also review the index");
  await card.filter({ hasText: "Review the index" }).waitFor();
  await composer().fill("keep this draft");
  await job.getByText(age, { exact: true }).waitFor({ state: "hidden", timeout: 3000 });
  expect(await job.locator(".activity-progress").innerText()).not.toBe(age);
  for (const width of [320, 768, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: width < 1000 ? "dark" : "light", reducedMotion: width === 768 ? "reduce" : "no-preference" });
    const geometry = await card.evaluate(el => {
      const doc = el.ownerDocument;
      const label = el.querySelector(".activity-label")!;
      return { overflow: doc.documentElement.scrollWidth > doc.documentElement.clientWidth,
        overlap: el.getBoundingClientRect().top < doc.querySelector(".exchange-pane")!.getBoundingClientRect().bottom - 1,
        motion: doc.defaultView!.getComputedStyle(label).animationName };
    });
    expect({ width, ...geometry }).toEqual({ width, overflow: false, overlap: false, motion: "none" });
  }
  const parallel = await layout();
  // Reading back while the last tasks end: the text in view stays where it is.
  await page.setViewportSize({ width: 1280, height: 420 });
  const log = page.locator("#live");
  await log.hover();
  await page.mouse.wheel(0, -120);
  await page.locator(".jump-latest:not([aria-hidden])").waitFor();
  await page.waitForTimeout(300);
  const reading = await log.evaluate(el => [el.scrollTop, el.getBoundingClientRect().top]);
  await Bun.write(`${box.work}/finish.txt`, "done");
  await job.waitFor({ state: "detached" });
  expect(await card.innerText()).toContain("Review the index");
  expect(await log.evaluate(el => [el.scrollTop, el.getBoundingClientRect().top])).toEqual(reading);
  expect(await composer().evaluate(el => el.ownerDocument.activeElement === el)).toBe(true);
  fake.release();
  await card.waitFor({ state: "detached" });
  await page.getByText("Review complete.", { exact: true }).waitFor();
  await lane.waitFor({ state: "hidden" });
  expect(await log.evaluate(el => [el.scrollTop, el.getBoundingClientRect().top])).toEqual(reading);
  await page.setViewportSize({ width: 1920, height: 900 });
  expect(await layout()).toEqual(parallel);
  expect(await composer().inputValue()).toBe("keep this draft");
  expect(fake.requests).toHaveLength(7);
}, 30000);

test("progress written before a steer stays visible, in order, while the redirected reply streams (#121)", async () => {
  fake.script(
    { chunks: ["Starting checks."], toolUse: { id: "start", name: "shell", input: {
      command: "while (-not (Test-Path 'finish.txt')) { Start-Sleep -Milliseconds 500 }", timeout: 1,
    } } },
    { chunks: ["Watching checks."], toolUse: { id: "poll", name: "job", input: { id: 1, wait: 240 } } },
    { chunks: ["Redirected ", "reply."], holdLast: true },
    { chunks: ["Again ", "redirected."], holdLast: true },
  );
  await openLive("yolo");
  await enter("run checks");
  const live = page.locator("#live");
  await live.getByText("Watching checks.").waitFor();
  await page.locator(".activity-card").filter({ hasText: /Waiting for command #1/ }).waitFor({ timeout: 5000 });
  await enter("focus on lint first", "Control+Enter");
  await live.getByText("Redirected").waitFor({ timeout: 5000 });
  // Visible: on screen in the chat, not only in the record or folded inside a closed Worked.
  const shown = async () => Promise.all(["Starting checks.", "Watching checks.", "Redirected"].map(text => live.getByText(text).first().isVisible()));
  expect(await shown()).toEqual([true, true, true]);
  const order = await live.evaluate(root => ["Starting checks.", "Watching checks.", "focus on lint first", "Redirected"]
    .map(text => root.textContent!.indexOf(text)));
  expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!))).toBe(true);
  // A second steer keeps all of it readable too.
  await enter("and the docs", "Control+Enter");
  await live.getByText("Again").waitFor({ timeout: 5000 });
  expect(await Promise.all(["Starting checks.", "Watching checks.", "Redirected"].map(text => live.getByText(text).first().isVisible()))).toEqual([true, true, true]);
  // Once the redirected work finishes, the interrupted turns fold as any finished turn does.
  await Bun.write(`${box.work}/finish.txt`, "done");
  fake.release();
  await live.getByText("Again redirected.").waitFor({ timeout: 5000 });
  for (const deadline = Date.now() + 5000; await live.getByText("Starting checks.").first().isVisible(); await Bun.sleep(50))
    if (Date.now() > deadline) throw new Error("Starting checks. stayed open after the work finished");
  expect(await live.getByText("Again redirected.").isVisible()).toBe(true);
}, 30000);
