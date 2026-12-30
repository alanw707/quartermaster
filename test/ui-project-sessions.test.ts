import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { DESIGNS } from "../src/appearance.ts";
import { sandbox, serve } from "./harness.ts";

// Keep the live stream under test control without starting 44 real workers.
test("60 sessions, six projects and 44 workers keep the sidebar usable across designs and widths", async () => {
  const box = sandbox();
  mkdirSync(join(box.home, "sessions"), { recursive: true });
  const events = [{ type: "session_start", sessionId: "session-0", cwd: box.work, model: "test" }, { type: "session_end", reason: "user_exit" }];
  writeFileSync(join(box.home, "sessions", "session-0.jsonl"), events.map((event, seq) => JSON.stringify({ ...event, seq, time: new Date().toISOString() })).join("\n") + "\n");
  const core = await serve(box);
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const projects = Array.from({ length: 60 }, (_, i) => ({
      id: `session-${i}`, title: `Session ${i} ${"long title ".repeat(10)}`, cwd: `project-${i % 6}-${"long".repeat(12)}`,
      started: new Date(1700000000000 - i * 1000).toISOString(), status: "ended", turns: 1, costText: "?",
    }));
    const workers = Array.from({ length: 44 }, (_, i) => ({
      ...projects[0], id: `worker-${i}`, title: `Check job ${i}`, brief: { chief: "session-0", job: 1 + i % 4, toolCallId: `call-${Math.floor(i/4)}` },
      ...(i < 4 ? { status: "running", live: { busy: true, status: i === 0 ? "waiting" : "running" } } : { endReason: "reported", changedFiles: i < 8 ? 1 : 0 }),
    }));
    await page.addInitScript(`(() => {
      const sessions = ${JSON.stringify([...projects, ...workers])};
      const original = window.fetch;
      window.fetch = (input, init) => {
        if (!String(input).endsWith("/api/sessions/events")) return original(input, init);
        return Promise.resolve(new Response(new ReadableStream({ start(controller) {
          const send = value => controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(value) + "\\n\\n"));
          send({ type: "snapshot", sessions });
          window.addEventListener("change-worker", e => send(e.detail));
        }}), { headers: { "Content-Type": "text/event-stream" } }));
      };
    })()`);
    await page.goto(core.open);
    const nav = page.locator("#sidebar");
    const chief = nav.locator('[data-session="session-0"]');
    await chief.waitFor();
    expect(await nav.locator(".folder").count()).toBe(6);
    // Three latest per project plus the older chief with a waiting worker.
    expect(await nav.locator(".session-item").count()).toBe(19);
    expect(await nav.locator(".project-attention").count()).toBe(1);
    await chief.getByRole("link").click();
    const team = page.locator(".team-map");
    await team.getByText("40 finished, 4 to review", { exact: true }).waitFor();
    expect(await team.locator("[data-worker]:visible").count()).toBe(4);
    await page.evaluate('window.dispatchEvent(new CustomEvent("change-worker", {detail: ' + JSON.stringify({type:"changed",session:{...projects[0], reviewedWorkers:["worker-4","worker-5"]}}) + '}))');
    await team.getByText("40 finished, 2 to review", { exact: true }).click();
    expect(await team.locator("[data-worker]:visible").count()).toBe(44);
    await page.getByRole("button", { name: "Tools panel", exact: true }).click();
    await team.waitFor({ state: "hidden" });
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 720 });
      if (width === 320) await page.getByRole("button", { name: "Sessions and settings" }).click();
      for (const design of DESIGNS) for (const mode of ["light", "dark"]) {
        await page.locator("html").evaluate((el, theme) => { Object.assign(el.dataset, theme); }, {design, mode});
        await chief.getByRole("link").focus();
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("Enter");
        const menu = chief.locator(".row-actions:popover-open");
        await menu.waitFor();
        expect(await menu.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= el.ownerDocument.defaultView!.innerWidth; })).toBe(true);
        await page.keyboard.press("Escape");
        expect(await nav.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
    }
    const link = chief.getByRole("link");
    await link.focus();
    const top = (await link.boundingBox())!.y;
    for (const worker of workers.slice(0, 4)) {
      const session = { ...worker, live: undefined, status: "ended", endReason: "reported" };
      await page.evaluate(`window.dispatchEvent(new CustomEvent("change-worker", {detail: ${JSON.stringify({type: "changed", session})}}))`);
    }
    await nav.locator(".project-attention").waitFor({ state: "detached" });
    expect(await link.evaluate(el => el === el.ownerDocument.activeElement)).toBe(true);
    expect((await link.boundingBox())!.y).toBe(top);
  } finally { await browser.close(); await core.stop(); box.cleanup(); }
}, 60000);
