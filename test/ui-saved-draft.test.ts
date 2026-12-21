import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

type Box = { x: number; y: number; width: number; height: number };

test("Saved draft stays inside the live composer column and clear of the message", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const browser = await chromium.launch({ channel: "msedge" });
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 800 } });
    page.setDefaultTimeout(5000);
    await page.goto(core.open);
    const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" }) });
    expect(response.status).toBe(201);
    const { id } = await response.json() as { id: string };
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    const input = page.locator("#composer textarea");
    await input.fill("A message I want to keep");
    const trigger = page.getByRole("button", { name: "Saved draft", exact: true });
    await trigger.click();
    await page.getByRole("button", { name: "Save draft locally" }).click();
    await page.locator("#composer .saved-draft pre").waitFor();
    for (const width of [1500, 1024, 760]) {
      await page.setViewportSize({ width, height: 640 });
      const panel = (await page.locator("#composer .saved-draft").boundingBox())!;
      const composer = (await page.locator("#composer .composer-box").boundingBox())!;
      const message = (await input.boundingBox())!;
      expect(panel.x + panel.width).toBeLessThanOrEqual(composer.x + composer.width + 1);
      expect(panel.x).toBeGreaterThanOrEqual(composer.x - 1);
      expect(panel.y).toBeGreaterThanOrEqual(0);
      expect(panel.y + panel.height).toBeLessThanOrEqual(message.y);
    }
    await page.locator(".draft-heading button").press("Escape");
    expect(await trigger.getAttribute("aria-expanded")).toBe("false");
    expect(await page.locator(".draft-toggle:focus").count()).toBe(1);
    expect(await input.inputValue()).toBe("A message I want to keep");
    expect(fake.requests).toHaveLength(0);
  } finally { await browser.close(); await core.stop(); await fake.stop(); box.cleanup(); }
}, 30000);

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
      await page.getByRole("button", {name:"Start a session"}).click();
      await page.locator(".saved-draft summary").click();
      return page;
    };
    const first = await open();
    const url = "/api/drafts/home";
    const original = await core.json(url);
    await first.getByLabel("What would you like to work on?").fill("/workflow do not run");
    expect((await core.json(url)).text).toBe("");
    await first.getByRole("button", {name:"Save draft locally"}).click();
    await first.locator(".saved-draft pre").waitFor();
    const stale = await core.api(url, { method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({...original, text:"stale"}) });
    expect(stale.status).toBe(409);
    await first.close();
    await core.stop();
    core = await serve(box, env);
    const page = await open();
    const input = page.getByLabel("What would you like to work on?");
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

test("a long Saved draft beside the Tools panel keeps Interrupt and Send reachable while a reply runs", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const browser = await chromium.launch({ channel: "msedge" });
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 800 } });
    page.setDefaultTimeout(5000);
    await page.goto(core.open);
    const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "allow-edits" }) });
    expect(response.status).toBe(201);
    const { id } = await response.json() as { id: string };
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    fake.script({ chunks: ["Working on it", " now."], holdLast: true });
    const input = page.locator("#composer textarea");
    await input.fill("Start");
    await input.press("Enter");
    const stop = page.locator("#composer .stop-turn");
    await stop.waitFor();
    // A long draft, saved while the reply runs.
    const draft = Array.from({ length: 40 }, (_, n) => `Line ${n + 1} of a long draft I want to keep`).join("\n");
    await input.fill(draft);
    await page.getByRole("button", { name: "Saved draft", exact: true }).click();
    await page.getByRole("button", { name: "Save draft locally" }).click();
    await page.locator("#composer .saved-draft pre").waitFor();
    await page.getByRole("button", { name: "Tools panel" }).click();
    await page.locator("#drawer").waitFor();
    const send = page.locator('#composer button[type="submit"]');
    // An element is reachable when it is inside the viewport and is what a click at its centre hits.
    const reachable = (selector: string) => page.locator(selector).evaluate((el) => {
      const view = el.ownerDocument.defaultView!;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.left < 0 || r.top < 0 || r.right > view.innerWidth || r.bottom > view.innerHeight) return "outside";
      const hit = el.ownerDocument.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit && (hit === el || el.contains(hit)) ? "ok" : "covered";
    });
    // Beside the Tools panel at 1500 and 1024; at 760 the panel covers the chat, so it is closed first.
    for (const width of [1500, 1024, 760]) {
      if (width === 760) await page.getByRole("button", { name: "Tools panel" }).click();
      await page.setViewportSize({ width, height: 640 });
      // One snapshot of all four boxes, taken once two frames in a row agree: the layout (and the
      // Tools panel closing at 760) has settled. A lasting overlap still fails below.
      const boxes = () => page.locator("#composer").evaluate(async (root) => {
        const frame = () => new Promise(resolve => root.ownerDocument.defaultView!.requestAnimationFrame(resolve));
        const take = () => JSON.stringify([".saved-draft", ".composer-box", "textarea", ".composer-row"].map(sel => {
          const r = root.querySelector(sel)!.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        }));
        let last = "";
        for (let i = 0; i < 60; i++) {
          await frame();
          const now = take();
          if (now === last) break;
          last = now;
        }
        return JSON.parse(last) as Box[];
      });
      const [panel, composer, message, row] = (await boxes()) as [Box, Box, Box, Box];
      expect(panel.x + panel.width).toBeLessThanOrEqual(composer.x + composer.width + 1);
      expect(panel.y + panel.height).toBeLessThanOrEqual(message.y);
      // The message keeps at least its chosen height (one line by default) and never runs under the controls.
      expect(message.height).toBeGreaterThanOrEqual(30);
      expect(message.y + message.height).toBeLessThanOrEqual(row.y + 1);
      expect({ width, stop: await reachable("#composer .stop-turn") }).toEqual({ width, stop: "ok" });
      expect({ width, send: await reachable('#composer button[type="submit"]') }).toEqual({ width, send: "ok" });
    }
    expect(await input.inputValue()).toBe(draft);
    // Only the first message was sent: saving and resizing send nothing.
    expect(fake.requests).toHaveLength(1);
    await stop.click();
    await send.waitFor();
    expect(await input.inputValue()).toBe(draft);
  } finally { fake.release(); await browser.close(); await core.stop(); await fake.stop(); box.cleanup(); }
}, 30000);
