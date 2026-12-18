/** Offline UX comparison: run with QM_CLI pointing at each release, on the same
 * machine. Set QM_TEST_WEBVIEW=1 for matched native packages; otherwise Edge. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { sandbox, serve } from "../test/harness.ts";
import { startFakeProvider } from "../test/fake-provider.ts";
import { desktopWindow } from "./bench-webview.ts";

const box = sandbox(), fake = startFakeProvider();
const native = process.env.QM_TEST_WEBVIEW === "1";
const heavy = process.argv.includes("--heavy");
const soak = Number(process.env.QM_SOAK_MINUTES ?? 0);
assert(Number.isFinite(soak) && soak >= 0 && soak <= 60 && (!soak || native));
const hz = Number(process.env.QM_TEST_HZ || 60);
assert(Number.isFinite(hz) && hz > 0);
await box.run(["login", "anthropic"], "sk-ant-local-test-key\n");
const warm = process.argv.includes("--warm");
const system = process.argv.includes("--system");
if (warm) {
  assert(native, "Warm profiles require WebView2");
  const prime = await desktopWindow(box, fake.url, system, {}, true);
  await prime.stop();
}
const core = native ? await desktopWindow(box, fake.url, system, {}, warm) : await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
const browser = native ? undefined : await chromium.launch({ channel: "msedge" });
try {
  const page = "page" in core ? core.page : await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  if ("open" in core) await page.goto(core.open);
  const resources = async (phase: string) => {
    if ((!soak && !warm) || !("pid" in core)) return;
    const sample = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-File", join(import.meta.dir, "sample-desktop.ps1"), String(core.pid)],
      { windowsHide: true, stdout: "pipe", stderr: "inherit" });
    const text = await new Response(sample.stdout).text();
    assert.equal(await sample.exited, 0);
    console.log(JSON.stringify({ phase, at: Date.now(), ...JSON.parse(text) }));
  };
  await resources("startup");
  const job = (id: string) => ({ chunks: [], toolUse: { id, name: "shell", input: {
    command: `while (-not (Test-Path '${id}.txt')) { '47 pass'; '5 fail'; Start-Sleep -Milliseconds 150 }`, timeout: 1,
  } } });
  // A real large reply in the conversation, not just an inflated usage label.
  const history = heavy ? "alpha beta gamma delta ".repeat(26000) : "";
  const historyTokens = heavy ? (await import("gpt-tokenizer/encoding/o200k_base")).countTokens(history) : 0;
  if (heavy) {
    assert(historyTokens >= 100000);
    fake.script({ chunks: [history] });
  }
  const markdown = "### Review\n\n- **Status**: ready\n- Read \u0060notes.txt\u0060\n\n~~~ts\nconst n = 123;\n~~~\n\n";
  fake.script(job("first"), job("second"), heavy
    ? { chunks: [markdown.repeat(20), ...Array.from({ length: 250 }, () => markdown)], chunkDelayMs: 24 }
    : { chunks: ["Long synthetic response for scrolling.\n\n".repeat(180)] });
  const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
  assert.equal(response.status, 201);
  const { id } = await response.json() as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  const field = page.locator("#composer textarea");
  if (heavy) {
    await field.fill("Create synthetic history");
    await field.press("Enter");
    await page.locator(".working-line.last").waitFor();
  }
  await field.fill("Run two checks");
  await field.press("Enter");
  if (heavy) await page.waitForFunction("document.querySelector('#live')?.textContent?.includes('notes.txt')");
  else await page.locator(".working-line.last").waitFor();
  await page.locator(".activity-task").nth(1).waitFor();
  await field.focus();
  const cdp = process.argv.includes("--profile") ? await page.context().newCDPSession(page) : undefined;
  await cdp?.send("Performance.enable");
  const readMetrics = async () => Object.fromEntries((await cdp?.send("Performance.getMetrics"))?.metrics.map(m => [m.name, m.value]) ?? []);
  const initial = await readMetrics();
  await page.evaluate(`{
    const field = document.querySelector('#composer textarea');
    const log = document.querySelector('#live');
    if (log.scrollHeight < log.clientHeight * 2) throw Error('Expected scrollable transcript');
    window.samples = {input: [], scroll: []};
    field.addEventListener('input', () => {
      const start = performance.now();
      requestAnimationFrame(() => samples.input.push(performance.now() - start));
    }, {capture: true});
    window.scrollProbe = new Promise(resolve => {
      let previous;
      function step(now) {
        if (previous !== undefined) samples.scroll.push(now - previous);
        previous = now;
        log.scrollTop = 100 + samples.scroll.length * 2;
        if (samples.scroll.length < 180) requestAnimationFrame(step); else resolve();
      }
      requestAnimationFrame(step);
    });
  }`);
  const draft = "Check the current status while I keep reading the first reply.";
  await page.keyboard.type(draft, { delay: 30 });
  await page.evaluate("window.scrollProbe");
  const final = await readMetrics();
  await cdp?.detach();
  const timingMs = cdp && Object.fromEntries(["TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration"]
    .map(key => [key, key in final && key in initial ? Math.round((final[key]! - initial[key]!) * 1000) : null]));
  const measure = () => page.evaluate(`['#live','#composer'].map(s=>document.querySelector(s).getBoundingClientRect().top).concat(document.querySelector('#live').scrollTop)`) as Promise<number[]>;
  if (heavy) await page.locator(".working-line.last").waitFor();
  if (warm && !soak) await resources("active");
  if (soak) {
    const until = Date.now() + soak * 60000;
    while (Date.now() < until) {
      await resources("active");
      await page.waitForTimeout(Math.min(60000, Math.max(0, until - Date.now())));
    }
  }
  const before = await measure();
  for (const name of ["first", "second"]) await Bun.write(join(box.work, name + ".txt"), "done");
  await page.locator(".activity-card").waitFor({ state: "detached" });
  await page.waitForTimeout(300);
  const after = await measure();
  if (soak || warm) {
    await resources("settled");
    await page.waitForTimeout(30000);
    await resources("idle");
  }
  const samples = await page.evaluate("window.samples") as Record<string, number[]>;
  const summary = (values: number[]) => {
    const sorted = [...values].sort((a,b) => a-b);
    const pct = (q: number) => Number(sorted[Math.ceil(sorted.length * q)-1]!.toFixed(2));
    return { n: values.length, p50: pct(.5), p95: pct(.95), p99: pct(.99), stalls: values.filter(t => t > 50).length };
  };
  assert.equal(samples.input!.length, draft.length);
  assert.equal(await field.inputValue(), draft);
  assert(await field.evaluate(el => el === el.ownerDocument.activeElement));
  assert.equal(fake.requests.length, heavy ? 4 : 3);
  const input = summary(samples.input!), scroll = summary(samples.scroll!);
  const missed = samples.scroll!.reduce((n, ms) => n + Math.max(0, Math.round(ms * hz / 1000) - 1), 0);
  console.log(JSON.stringify({ native, warm, historyTokens, hz, input, scroll, missed, timingMs, before, after,
    scale: await page.evaluate("devicePixelRatio"),
    ...("graphics" in core ? { graphics: core.graphics, edge: core.edge } : {}),
    ...(process.argv.includes("--samples") ? { samples } : {}) }));
  if (process.argv.includes("--accessibility")) {
    assert(heavy, "Use --heavy for the searchable history fixture");
    const colors = new Set<string>();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.waitForFunction(`matchMedia('(prefers-color-scheme: ${colorScheme})').matches && matchMedia('(prefers-reduced-motion: reduce)').matches`);
      colors.add(await page.evaluate("getComputedStyle(document.querySelector('#live')).color"));
      const composer = page.getByRole("textbox", { name: "Message", exact: true });
      assert(await composer.isEditable());
      await composer.focus();
      await page.keyboard.press("Tab");
      assert(!await composer.evaluate(el => el === el.ownerDocument.activeElement));
      await page.keyboard.press("Shift+Tab");
      assert(await composer.evaluate(el => el === el.ownerDocument.activeElement));
      // Keep the user's clipboard untouched. Inspect the selected plain text
      // in the copy event and prevent the browser's system clipboard write.
      const selected = await page.evaluate(`(() => {
        getSelection().removeAllRanges();
        if (!window.find('alpha beta gamma delta', false, false, true)) return null;
        let text = null;
        const capture = e => { e.preventDefault(); text = getSelection().toString(); };
        document.addEventListener('copy', capture, true);
        try { document.execCommand('copy'); } finally { document.removeEventListener('copy', capture, true); }
        return text;
      })()`);
      assert.equal(selected, "alpha beta gamma delta");
      assert.equal(await composer.inputValue(), draft);
      assert((await page.locator("#live").ariaSnapshot()).includes("notes.txt"));
    }
    assert.equal(colors.size, 2);
    await field.focus();
    await page.evaluate("window.dispatchEvent(new Event('qm-refresh'))");
    await page.waitForTimeout(1000);
    assert.equal(await field.inputValue(), draft);
    assert(await field.evaluate(el => el === el.ownerDocument.activeElement));
    assert.equal(fake.requests.length, 4);
    console.log("Light/dark, reduced motion, keyboard, accessible text, find/selection/copy and refresh passed");
  }
  if (!process.argv.includes("--baseline")) {
    assert.deepEqual(after, before, "Activity dismissal shifted the transcript, composer or reading position");
    assert(input.p95 < 50 && scroll.p95 < 50, "p95 frame budget exceeded");
  }
} finally {
  fake.release(); await browser?.close(); await core.stop(); await fake.stop(); box.cleanup();
}
