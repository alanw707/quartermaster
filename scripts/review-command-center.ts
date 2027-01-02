/**
 * Reproducible Windows accessibility fixture. Set QM_CLI to the packaged
 * qm.exe. Add --manual to leave the same state open for a reviewer.
 * The 500 messages are display fixtures inserted in the snapshot stream.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { sandbox, eventually } from "../test/harness.ts";
import { startFakeProvider } from "../test/fake-provider.ts";
import { desktopWindow } from "./bench-webview.ts";

const box = sandbox(), fake = startFakeProvider(40);
let native: Awaited<ReturnType<typeof desktopWindow>> | undefined;
try {
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  native = await desktopWindow(box, fake.url, true, { QM_SUGGESTIONS: "0" }, false, undefined, "center");
  const { page, api } = native;
  page.setDefaultTimeout(12000);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  const post = async (path: string, body: object) => {
    const response = await api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) throw Error(await response.text());
    return response.json() as Promise<{ id: string }>;
  };
  // Change only the sandbox's display stream. Reassemble complete event lines
  // before adding messages so chunk boundaries cannot corrupt the snapshot.
  await page.evaluate(() => {
    const w = globalThis as any;
    const fetch = w.fetch.bind(w);
    const messages = Array.from({ length: 500 }, (_, i) => ({ kind: i % 2 ? "reply" : "user", text: "Fixture message " + i + " checking the deployment guide." }));
    w.fetch = async (...args: unknown[]) => {
      const r = await fetch(...args);
      if (!r.url.endsWith("/api/live/events")) return r;
      let tail = "";
      const append = (line: string) => {
        if (!line.includes("stream_opened")) return line;
        const frame = JSON.parse(line);
        if (frame.event?.type === "stream_opened") frame.event.exchange.unshift(...messages);
        return JSON.stringify(frame);
      };
      return new Response(r.body.pipeThrough(new w.TextDecoderStream()).pipeThrough(new w.TransformStream({
        transform(chunk: string, controller: { enqueue(text: string): void }) {
          const lines = (tail + chunk).split("\n");
          tail = lines.pop()!;
          if (lines.length) controller.enqueue(lines.map(append).join("\n") + "\n");
        },
        flush(controller: { enqueue(text: string): void }) { if (tail) controller.enqueue(append(tail)); },
      })).pipeThrough(new w.TextEncoderStream()), { headers: r.headers });
    };
  });
  for (let i = 0; i < 12; i++) {
    const cwd = join(box.work, "Service " + (i % 4) + " for media and content delivery in multiple regions");
    mkdirSync(cwd, { recursive: true });
    const { id } = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd, permissionLevel: "ask", ...(i === 11 ? { mode: "lead" } : {}) });
    fake.script(i < 3 ? { chunks: [], toolUse: { id: "approve" + i, name: "shell",
      input: { command: "echo approve" + i, summary: "Show output" } } } :
      i < 5 ? { chunks: [], status: 400, errorMessage: "Failed job" } : { chunks: ["Ready"] });
    await post("/api/sessions/" + id + "/messages", { text: "Task " + i + " validate documentation, update links and check authorization before the next release" });
    await eventually("scripted request", () => fake.requests.length === i + 1);
  }

  await page.getByRole("region", { name: "Command center" }).waitFor();
  const activity = page.getByRole("button", { name: "Focus", exact: true });
  if (await activity.getAttribute("aria-pressed") === "true") await activity.click();
  await page.getByRole("button", { name: /Show earlier jobs/ }).click();
  await page.locator(".cc-job").nth(11).waitFor();
  await page.locator(".cc-job").filter({ hasText: "Task 11 " }).first().press("Enter");
  await page.locator(".cc-thread").getByText("Fixture message 499", { exact: false }).waitFor();
  await page.locator(".cc-core").getByText(/3 need you.*2 stuck/).waitFor();
  assert.equal(await page.locator(".cc-thread .cc-user").count(), 251);
  assert.equal(await page.locator(".cc-job").count(), 12);
  assert.equal(await page.locator(".cc-top select").count(), 0);
  assert.match(await page.locator(".cc-home").innerText(), /Service 3/);
  assert.equal(await page.locator(".cc-job small").filter({hasText: /Service [012]/}).count(), 9);
  await activity.click();
  const client = await page.context().newCDPSession(page);
  for (const [width, zoom] of [[1440, 1], [1440, 2], [320, 1]] as const) {
    await client.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.evaluate(z => { (globalThis as any).document.documentElement.style.zoom = String(z); }, zoom);
    await page.waitForTimeout(350);
    const dimensions = await page.locator(".cc").evaluate((el, target) => {
      el.style.maxWidth = target + "px";
      return [el.scrollWidth, el.clientWidth];
    }, width / zoom);
    const outer = await page.locator("#view").evaluate(el => {
      el.scrollTop = el.scrollHeight;
      return [el.scrollTop, el.scrollHeight - el.clientHeight];
    });
    assert.deepEqual(outer, [0, 0], "Only the conversation and activity panes should scroll");
    assert.ok(dimensions[1]! <= width / zoom);
    assert.equal(dimensions[0], dimensions[1], "Command center overflows horizontally at " + width + " / " + zoom);
    // Measure both themes against the actual conversation surface.
    const minimum = await page.locator(".cc-core").evaluate(el => {
      const w = globalThis as any;
      const style = (node: unknown) => w.getComputedStyle(node);
      const luminance = (color: string) => {
        const channels = color.match(/\d+/g)!.slice(0, 3).map(n => Number(n) / 255);
        const [r,g,b] = channels.map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
        return .2126 * r! + .7152 * g! + .0722 * b!;
      };
      const root = w.document.documentElement;
      const saved = root.getAttribute("data-mode");
      const state = el.dataset.state;
      const globe = el.querySelector("canvas")!.getBoundingClientRect();
      const width = Math.round(parseFloat(style(el.querySelector("canvas")).width));
      if (width > 248 || width < 58 || Math.abs(globe.width / globe.height - 420/284) > .02 || globe.left < el.getBoundingClientRect().left - 1 || globe.right > el.getBoundingClientRect().right + 1) throw Error("Unexpected globe width " + width);
      const column = el.parentElement!;
      const bounds = column.getBoundingClientRect();
      const center = bounds.left + (bounds.width * column.clientWidth / column.offsetWidth) / 2;
      if (Math.abs(globe.left + globe.width/2 - center) > 2) throw Error("Globe is off center");
      let min = Infinity;
      try {
        for (const theme of ["dark","light"]) {
          root.setAttribute("data-mode", theme);
          const bg = luminance(style(el.closest(".cc")).backgroundColor);
          for (const mode of ["idle","listening","thinking","waiting","stuck","working","done"]) {
          el.dataset.state = mode;
          for (const selector of ["strong", "span"]) {
            const label = el.querySelector(selector)!;
            const rect = label.getBoundingClientRect();
            if (rect.top < globe.bottom - 0.5) throw Error("Core overlaps " + selector);
            const fg = luminance(style(label).color);
            min = Math.min(min, (Math.max(bg,fg) + .05) / (Math.min(bg,fg) + .05));
          }
        }
        }
      } finally { el.dataset.state = state; if (saved) root.setAttribute("data-mode", saved); else root.removeAttribute("data-mode"); }
      return min;
    });
    assert.ok(minimum >= 4.5, "Insufficient contrast for the core labels");
    const tree = await client.send("Accessibility.getFullAXTree");
    const buttons = tree.nodes.filter(n => n.role?.value === "button" && !n.ignored);
    assert.ok(buttons.length >= 12 && buttons.every(n => n.name?.value), "Missing button names");
    console.log({ width, zoom, dimensions, minimum, buttons: buttons.length });
  }
  await page.locator(".cc").evaluate(el => { el.style.maxWidth = ""; });
  await client.send("Emulation.clearDeviceMetricsOverride");
  await client.detach();
  await activity.press("Space");
  await page.locator(".cc-agents").waitFor();
  await activity.press("Space");
  await page.locator(".cc-agents").waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  assert.equal(fake.requests.length, 12);
  if (process.argv.includes("--manual")) {
    console.log("Use the desktop window for the review. Return to this terminal and press Enter to close the fixture.");
    await Bun.stdin.stream().getReader().read();
  }
} catch (error) {
  console.error("Desktop review failed", error);
  throw error;
} finally {
  fake.release();
  await native?.stop();
  await fake.stop();
  // An unused Windows shell helper inherits this directory until CONNECT_WITHIN (60s).
  await eventually("desktop fixture released", () => {
    try { box.cleanup(); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EBUSY") throw e; return false; }
  }, { timeout: 70000, interval: 500 });
}
