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
await box.run(["login", "anthropic"], "sk-ant-local-test-key\n");
const core = native ? await desktopWindow(box, fake.url, false) : await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
const browser = native ? undefined : await chromium.launch({ channel: "msedge" });
try {
  const page = "page" in core ? core.page : await browser!.newPage({ viewport: { width: 1280, height: 900 } });
  if ("open" in core) await page.goto(core.open);
  const job = (id: string) => ({ chunks: [], toolUse: { id, name: "shell", input: {
    command: `while (-not (Test-Path '${id}.txt')) { '47 pass'; '5 fail'; Start-Sleep -Milliseconds 150 }`, timeout: 1,
  } } });
  fake.script(job("first"), job("second"), { chunks: ["Long synthetic response for scrolling.\n\n".repeat(180)] });
  const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) });
  assert.equal(response.status, 201);
  const { id } = await response.json() as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  const field = page.locator("#composer textarea");
  await field.fill("Run two checks");
  await field.press("Enter");
  await page.locator(".working-line.last").waitFor();
  await page.locator(".activity-task").nth(1).waitFor();
  await field.focus();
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
  const measure = () => page.evaluate(`['#live','#composer'].map(s=>document.querySelector(s).getBoundingClientRect().top).concat(document.querySelector('#live').scrollTop)`) as Promise<number[]>;
  const before = await measure();
  for (const name of ["first", "second"]) await Bun.write(join(box.work, name + ".txt"), "done");
  await page.locator(".activity-card").waitFor({ state: "detached" });
  await page.waitForTimeout(300);
  const after = await measure();
  const samples = await page.evaluate("window.samples") as Record<string, number[]>;
  const p95 = (values: number[]) => values.sort((a,b) => a-b)[Math.ceil(values.length * .95)-1]!;
  assert.equal(samples.input!.length, draft.length);
  assert.equal(await field.inputValue(), draft);
  assert(await field.evaluate(el => el === el.ownerDocument.activeElement));
  assert.equal(fake.requests.length, 3);
  console.log(JSON.stringify({ native, inputFrameP95Ms: p95(samples.input!), scrollFrameP95Ms: p95(samples.scroll!),
    slowFrames: samples.scroll!.filter(t => t > 50).length, before, after }));
  if (!process.argv.includes("--baseline")) {
    assert.deepEqual(after, before, "Activity dismissal shifted the transcript, composer or reading position");
    assert(p95(samples.input!) < 50 && p95(samples.scroll!) < 50, "p95 frame budget exceeded");
  }
} finally {
  fake.release(); await browser?.close(); await core.stop(); await fake.stop(); box.cleanup();
}
