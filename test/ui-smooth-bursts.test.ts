import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve } from "./harness.ts";

test("smooth replies show intermediate text even if the entire response arrives before a frame", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_APP_PID: String(process.pid), QM_WINDOW_GRAPHICS: "smooth" });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage({ reducedMotion: "no-preference" });
    await page.goto(core.open);
    const res = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }) });
    const { id } = await res.json() as { id: string };
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await input.waitFor();
    // [chunks the reply arrives in, its length]: two replies that warm the page's first renders, a typical reply as one burst and as many, a long one, one too long to watch, and less motion.
    const cases = [[1, 100, "warm"], [1, 800, "warm"], [1, 800], [15, 795], [1, 3000], [1, 5000], [1, 800, "reduce"]] as const;
    let paced = 0;
    for (const [index, [count, length, mode]] of cases.entries()) {
      if (mode === "reduce") await page.emulateMedia({ reducedMotion: "reduce" });
      const reply = "The parser reads each token and builds a tree before the checker runs. ".repeat(Math.ceil(length / 70)).slice(0, length - 1) + ".";
      fake.script({ chunks: Array.from({ length: count }, (_, i) => reply.slice(i * (length / count), (i + 1) * (length / count))) });
      await page.evaluate(`window.sizes = new Set(); window.stamps = []; window.gaps = []; window.watching = true;
        let last = performance.now();
        const tick = (now) => { if (window.stamps.length) window.gaps.push([now, now - last]); last = now; if (window.watching) requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
        window.observer = new MutationObserver(() => {
          const text = document.querySelectorAll('#live .reply .markdown')[${index}]?.textContent;
          if (text && !window.sizes.has(text.trimEnd().length)) { window.sizes.add(text.trimEnd().length); window.stamps.push(performance.now()); }
        }); window.observer.observe(document.querySelector('#live'), {childList:true,characterData:true,subtree:true})`);
      await input.fill(`sample ${index}`);
      await input.press("Enter");
      await page.locator("#live .reply .markdown:not([data-streaming])").nth(index).getByText(reply, { exact: true }).waitFor();
      // The frames between the first and the last visible step: what the reveal itself costs, not the turn's end.
      const { sizes, span, gap } = await page.evaluate(`window.observer.disconnect(); window.watching = false;
        const end = window.stamps.at(-1);
        ({ sizes: [...window.sizes], span: end - window.stamps[0], gap: Math.max(0, ...window.gaps.filter(([at]) => at <= end).map(([, gap]) => gap)) })`) as { sizes: number[]; span: number; gap: number };
      console.log(`${length} chars in ${count} chunk(s)${mode ? `, ${mode}` : ""}: ${sizes.length} updates over ${Math.round(span)} ms, worst frame ${Math.round(gap)} ms`);
      expect(sizes.at(-1)).toBe(length);
      if (mode === "warm") continue;
      if (mode === "reduce" || length > 4000) expect(sizes.length).toBeLessThanOrEqual(3);
      // A page that stalled (a busy machine) is shown the rest at once, as the buffer's own test pins; the others reveal as it would be typed.
      else if (gap < 100) {
        expect(sizes.length).toBeGreaterThan(15);
        expect(span).toBeGreaterThan(250);
        expect(span).toBeLessThan(1600);
        paced++;
      }
    }
    expect(paced).toBeGreaterThanOrEqual(1);

    // Thinking is streamed text too: its summary types out, and then its row settles to the collapsed "Thought for" line.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const thought = "Checking the parser first. " + "It reads each token and builds a tree before the checker runs. ".repeat(6);
    fake.script({ thinking: [thought], chunks: ["Done."] });
    await page.evaluate(`window.thoughts = new Set(); window.watchThought = new MutationObserver(() => {
      const all = document.querySelectorAll('#live .item.thinking'); const text = all[all.length - 1]?.textContent;
      if (text) window.thoughts.add(text.length);
    }); window.watchThought.observe(document.querySelector('#live'), {childList:true,characterData:true,subtree:true})`);
    await input.fill("think about it");
    await input.press("Enter");
    await page.locator("#live .reply .markdown", { hasText: "Done." }).last().waitFor();
    await page.locator("#live details.item.thinking").last().waitFor({ state: "attached" });
    const steps = await page.evaluate("window.watchThought.disconnect(); window.thoughts.size") as number;
    console.log(`${thought.length} characters of thinking: ${steps} visible steps`);
    expect(steps).toBeGreaterThan(5);
  } finally {
    await browser.close();
    await core.stop();
    await fake.stop();
    box.cleanup();
  }
}, 60000);
