/** Windows + Edge. Run with bun scripts/bench-visual.ts, optionally setting QM_CLI
 * to the installed qm.exe. Use --dense for a 20-row table. All traffic is local.
 * Output is JSON. All measured bytes are local, never a claim about billed image tokens. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright-core";
import { SessionBrowser } from "../src/browser/session-browser.ts";
import { storeScreenshot } from "../src/browser/tool.ts";
import { pixelDifference } from "../src/browser/visual.ts";
import type { VerdictView } from "../src/checks/view.ts";
import { startFakeProvider } from "../test/fake-provider.ts";
import { sandbox, serve, type Served } from "../test/harness.ts";

const viewport = { width: 1024, height: 768 };
const samples = 7;
assert(process.argv.slice(2).every(arg => arg === "--dense"), "Only --dense is supported");
const dense = process.argv.includes("--dense");
const table = dense ? `<table style="width:100%;text-align:left">
  <thead><tr><th>Check</th><th>Result</th><th>Elapsed</th><th>Files</th></tr></thead>
  <tbody>${Array.from({ length: 20 }, (_, i) =>
    `<tr style="background:${i % 2 ? "#f1f5fa" : "white"}"><td>Workspace ${i + 1} / build</td>
     <td>${i % 4 ? "Passed" : "Review changes"}</td><td>${i * 53 + 72} ms</td><td>${i + 3} checked</td></tr>`).join("")}</tbody>
</table>` : "";
const box = sandbox();
const provider = startFakeProvider();
let mode: "broken" | "shifted" | "fixed" = "fixed";
let pageRequest = 0;
const app = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: req => {
  if (new URL(req.url).pathname === "/") pageRequest = performance.now();
  return new Response(
    `<!doctype html><style>body{font:16px Segoe UI;padding:40px} button{font:inherit;margin-left:${mode === "shifted" ? 120 : 0}px}</style>
  <main><h1>Review</h1><button onclick="${mode === "broken" ? "console.error('Save failed')" : "this.textContent='Saved'"}">Save</button>${table}</main>`,
    { headers: { "content-type": "text/html" } },
  );
} });
const ms: Record<string, number[]> = {};
const bytes: Record<string, number> = {};
async function time<T>(label: string, action: () => Promise<T> | T) {
  const start = performance.now();
  const value = await action();
  (ms[label] ??= []).push(Number((performance.now() - start).toFixed(3)));
  return value;
}

function storage(dir: string) {
  const sizes = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => statSync(join(e.parentPath, e.name)).size);
  return { files: sizes.length, bytes: sizes.reduce((a, b) => a + b, 0) };
}

// Only the test browser's process IDs. A sample after the workload, not a peak.
async function resources(browser: Browser) {
  const client = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await client.send("SystemInfo.getProcessInfo");
    const ids = processInfo.map(p => p.id);
    assert(ids.length && ids.every(id => Number.isSafeInteger(id) && id > 0));
    const result = Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-Command",
      "$p = @(Get-Process -Id " + ids.join(",") + " -ErrorAction Stop); " +
      "($p | Measure-Object -Property PrivateMemorySize64 -Sum).Sum.ToString('0')"]);
    assert.equal(result.exitCode, 0, result.stderr.toString());
    const privateBytes = Number(result.stdout.toString().trim());
    assert(privateBytes > 0);
    return { processes: ids.length, privateBytes, cpuSeconds: processInfo.reduce((sum, p) => sum + p.cpuTime, 0) };
  } finally { await client.detach(); }
}

async function stages() {
  const root = join(box.work, ".quartermaster");
  const session = new SessionBrowser({ sessionId: "measure", profileRoot: join(box.home, "profiles"), origins: [app.url.origin], viewport });
  try {
    const page = await time("start", () => session.page());
    const profile = session.profileDir!;
    const browser = page.context().browser();
    assert(browser);
    await time("open", () => session.open(app.url.href));
    await page.locator("button").click();
    await page.getByText("Saved", { exact: true }).waitFor();
    let baseline: Buffer | undefined;
    const dir = join(box.home, "captures");
    for (let i = 0; i < samples; i++) {
      const text = await time("snapshot", () => page.ariaSnapshot());
      assert(text.includes("Saved"));
      assert.equal(text.includes("Workspace 20 / build"), dense);
      const png = await time("capture", () => page.screenshot({ animations: "disabled", caret: "hide" }));
      const encoded = await time("encode", () => png.toString("base64"));
      const stored = await time("store", () => storeScreenshot(dir, png));
      const read = await time("read", () => readFileSync(stored.path));
      assert.deepEqual(read, png);
      baseline ??= png;
      const reference = baseline;
      assert.equal(await time("compare", () => pixelDifference(reference, read)), 0);
      bytes.snapshot = Buffer.byteLength(text);
      bytes.png = png.length;
      bytes.base64 = encoded.length;
    }
    assert(baseline);
    const captures = storage(dir);
    assert.equal(captures.files, 1, "Identical screenshots should share storage");
    mkdirSync(join(root, "visual"), { recursive: true });
    writeFileSync(join(root, "visual", "saved.png"), baseline);
    const edge = await resources(browser);
    return { edge, captures, profile, baseline };
  } finally { await time("close", () => session.close()); }
}

async function retrieve(core: Served, url: string, hash: string, expected: Buffer) {
  for (let i = 0; i < samples; i++) {
    const body = await time("imageFetch", async () => {
      const response = await core.api(url);
      assert.equal(response.status, 200);
      return response.text();
    });
    const data = await time("base64Decode", () => Buffer.from(JSON.parse(body).png, "base64"));
    bytes.imageResponse = Buffer.byteLength(body);
    assert.equal(createHash("sha256").update(data).digest("hex"), hash);
    assert.deepEqual(data, expected);
  }
}

async function checks(baseline: Buffer) {
  const spec = { name: "Save", kind: "visual", url: app.url.href, viewport, baseline: "saved.png",
    steps: [{ action: "click", selector: "button" }], expectText: "Saved", threshold: 0.0001 };
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ checks: [spec] }));
  assert.equal((await box.run(["login", "anthropic"], "sk-ant-local-fixture\n")).code, 0);
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: provider.url });
  try {
    const response = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd: box.work, provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "yolo" }) });
    assert.equal(response.status, 201);
    const { id } = await response.json() as { id: string };
    const path = "/api/sessions/" + id;
    const runs = [];
    let previous: string | undefined;
    for (const state of ["broken", "shifted", "fixed"] as const) {
      mode = state;
      pageRequest = 0;
      const started = performance.now();
      assert.equal((await core.api(path + "/verify", { method: "POST" })).status, 202);
      const until = performance.now() + 55_000;
      let latest;
      do {
        await Bun.sleep(80);
        const view: VerdictView = await core.json(path + "/verdict");
        latest = view.checks[0]?.latest;
      } while ((!latest || latest.time === previous) && performance.now() < until);
      assert(latest && latest.time !== previous, "No new verdict for " + state);
      previous = latest.time;
      assert.equal(latest.exitCode, state === "fixed" ? 0 : 1, latest.tail);
      const visual = latest.visual;
      assert(visual?.actual && visual.expected && visual.steps === 1 && !visual.refused.length);
      if (state === "broken") {
        assert.match(latest.tail!, /Expected visible text/);
        assert(visual.console.some(entry => entry.text === "Save failed"));
      } else if (state === "shifted") {
        assert.match(latest.tail!, /Changed pixels/);
        assert(!latest.tail!.includes("Expected visible text"));
      } else {
        assert.equal(visual.difference, 0);
        assert.equal(visual.actual.sha256, visual.expected.sha256);
        await retrieve(core, path + "/screenshot/" + visual.actual.sha256, visual.actual.sha256, baseline);
        const ref = latest.outputRef;
        assert(ref);
        for (let i = 0; i < samples; i++) {
          const body = await time("verdictTextFetch", async () => {
            const result = await core.api(path + "/check-output/" + ref);
            assert.equal(result.status, 200);
            return result.text();
          });
          assert.equal(JSON.parse(body).output, "Visual check passed.");
          bytes.verdictTextResponse = Buffer.byteLength(body);
        }
      }
      assert(pageRequest >= started, "No document request received");
      const toDocumentMs = Math.round(pageRequest - started);
      runs.push({ state, toDocumentMs, cleanupMs: visual.cleanupMs, durationMs: latest.durationMs, exitCode: latest.exitCode, difference: visual.difference });
    }
    return { runs, outputs: storage(join(box.home, "sessions", id + ".outputs")) };
  } finally { await core.stop(); }
}

try {
  const { edge, captures, baseline, profile } = await stages();
  assert(!existsSync(profile), "Browser profile was retained");
  const results = await checks(baseline);
  assert.equal(provider.requests.length, 0);
  const medianMs = Object.fromEntries(Object.entries(ms).map(([k, series]) =>
    [k, [...series].sort((a, b) => a - b)[Math.floor(series.length / 2)]]));
  console.log(JSON.stringify({ fixture: dense ? "table" : "button", viewport, samples, ms, medianMs, bytes, captures, edge, ...results, providerRequests: 0 }));
} finally {
  app.stop(true);
  await provider.stop();
  box.cleanup();
}
