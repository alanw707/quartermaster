import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { sandbox, serve, type Served } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

test("core pauses offscreen, honors reduced motion and survives lost graphics; speech stays local", async () => {
  const browser = await chromium.launch({ channel: "msedge", args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const box = sandbox();
  const fake = startFakeProvider();
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    fake.script({ chunks: ["PRIVATE /foo/bar.ts", " done"], holdLast: true });
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.addInitScript(() => {
      const w = globalThis as any;
      w.framesDrawn = [];
      w.vertices = [];
      const raf = w.requestAnimationFrame.bind(w);
      w.requestAnimationFrame = (cb: (time: number) => void) => raf((time: number) => cb(w.slow ? (w.time += 150) : time));
      w.said = [];
      const original = w.HTMLCanvasElement.prototype.getContext;
      w.HTMLCanvasElement.prototype.getContext = function(this: any, type: string, options: any) {
        // Exercise actual shaders on CI's software device, even if the production
        // performance caveat would normally select the still fallback here.
        return original.call(this, type, { ...options, failIfMajorPerformanceCaveat: false });
      } as typeof original;
      // Every frame clears once. Mesh, tracks and light trails use separate draw calls.
      const clear = w.WebGLRenderingContext.prototype.clear;
      w.WebGLRenderingContext.prototype.clear = function(this: any, mask: number) {
        w.framesDrawn.push(performance.now());
        w.vertices.push(0);
        w.lights = new Set();
        clear.call(this, mask);
      };
      const draw = w.WebGLRenderingContext.prototype.drawArrays;
      w.WebGLRenderingContext.prototype.drawArrays = function(this: any, mode: number, start: number, count: number) {
        // Count a light once across its glow and centre passes.
        if (mode === this.POINTS && count === 10) w.lights.add(start);
        else w.vertices[w.vertices.length - 1] += count;
        draw.call(this, mode, start, count);
      };
      const speech = new EventTarget();
      Object.assign(speech, {
        getVoices: () => [{ localService: false, lang: "en-US" }, { localService: true, lang: "en-US" }],
        speak: (u: any) => w.said.push([u.text, u.voice?.localService]),
        cancel: () => w.stopped = true,
      });
      Object.defineProperty(w, "speechSynthesis", { value: speech });
      Object.defineProperty(w, "SpeechSynthesisUtterance", { value: class { constructor(public text: string) {} } });
    });
    await page.goto(core.open);
    await page.getByRole("button", { name: "App menu" }).click();
    await page.getByRole("link", { name: "Command center" }).click();
    await page.getByText("Ready when you are", { exact: true }).waitFor();
    const canvas = page.locator(".cc-core canvas");
    await page.waitForFunction(() => (globalThis as any).framesDrawn.length >= 3);
    const frames = () => page.evaluate(() => (globalThis as any).framesDrawn.length as number);
    const start = await frames();
    await page.waitForTimeout(500);
    expect(await frames() - start).toBeLessThanOrEqual(16);
    await page.evaluate(() => {
      const w = globalThis as any;
      Object.defineProperty(w.document, "hidden", { configurable: true, value: true });
      w.document.dispatchEvent(new Event("visibilitychange"));
    });
    const hidden = await frames();
    await page.waitForTimeout(220);
    expect(await frames()).toBe(hidden);
    await page.evaluate(() => {
      const w = globalThis as any;
      delete w.document.hidden;
      w.document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForFunction(n => (globalThis as any).framesDrawn.length > n, hidden);
    await page.getByRole("button", { name: "Agent usage" }).click();
    await page.getByRole("dialog").waitFor();
    const covered = await frames();
    await page.waitForTimeout(200);
    expect(await frames()).toBe(covered);
    await page.keyboard.press("Escape");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForTimeout(200);
    const still = await frames();
    await page.waitForTimeout(250);
    expect(await frames()).toBe(still);
    const voice = page.getByRole("button", { name: "Voice" });
    expect(await voice.getAttribute("aria-pressed")).toBe("false");
    await voice.click();
    const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work }) });
    expect(response.status).toBe(201);
    await page.getByRole("button", { name: "Continue conversation" }).click();
    await page.waitForFunction(() => (globalThis as any).lights.size === 0);
    const field = page.locator(".cc #field-message");
    await field.fill("Read the file");
    await field.press("Enter");
    await page.waitForFunction(() => (globalThis as any).lights.size === 1);
    await page.locator(".cc-thread").getByText("PRIVATE /foo/bar.ts").waitFor();
    fake.release();
    await page.getByText("A job finished.").waitFor();
    await page.waitForFunction(() => (globalThis as any).lights.size === 0);
    expect(await page.evaluate(() => (globalThis as any).said)).toEqual([["A job finished.", true]]);
    await field.press("x");
    expect(await page.evaluate(() => (globalThis as any).stopped)).toBe(true);
    await page.evaluate(() => {
      const w = globalThis as any;
      w.time = performance.now();
      w.slow = true;
    });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.waitForFunction(() => {
      const counts = (globalThis as any).vertices as number[];
      return new Set(counts).size >= 3 && counts.slice(-7).every(n => n === Math.min(...counts));
    });
    const levels = await page.evaluate(() => Array.from(new Set<number>((globalThis as any).vertices)));
    expect(levels).toHaveLength(3);
    expect(levels[0]! - levels[1]!).toBe(700); // interior points
    expect(levels[1]! - levels[2]!).toBe(2250); // ripple
    expect(levels[2]!).toBeGreaterThan(520); // visible surface remains
    const stopped = await frames();
    await page.waitForTimeout(250);
    expect(await frames()).toBe(stopped);
    await canvas.evaluate(c => (c as any).getContext("webgl")!.getExtension("WEBGL_lose_context")!.loseContext());
    await page.locator(".cc-core canvas[data-ready]").waitFor({ state: "detached" });
    expect(await field.inputValue()).toBe("x");
    expect(fake.requests).toHaveLength(1);
  } finally {
    fake.release();
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
