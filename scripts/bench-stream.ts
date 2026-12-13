/**
 * Reproduce the heavy streaming case without a provider account. One fresh
 * Edge process, two identical sessions. Repeat the command for cold samples.
 * --composer types the initiating message before measuring reply latency.
 * QM_CLI may point to an extracted qm.exe.
 * --desktop uses the Windows app beside QM_CLI. Add --system-graphics for the baseline.
 * --graphite-off, --raster-off or --software affects only this test process.
 */
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";
import { desktopWindow } from "./bench-webview.ts";
import { startFakeProvider } from "../test/fake-provider.ts";
import { sandbox, serve, type Served } from "../test/harness.ts";

const switches = [
  ["--software", "--disable-gpu"],
  ["--raster-off", "--disable-gpu-rasterization"],
  ["--graphite-off", "--disable-features=SkiaGraphite"],
] as const;
const flags = new Set<string>(["--desktop", "--system-graphics", "--composer", ...switches.map(([key]) => key)]);
for (const option of process.argv.slice(2)) assert.ok(flags.has(option), "Unknown benchmark argument " + option);
const selected = switches.filter(([option]) => process.argv.includes(option));
assert.ok(selected.length <= 1, "Use one graphics diagnostic at a time");
const args = selected.map(([, arg]) => arg);
const composer = process.argv.includes("--composer");
const draft = "checking input responsiveness during a streaming reply";
const code = Array.from({ length: 300 }, (_, i) => "export const value" + i + " = { id: " + i + ", name: 'Example' };\n");
const chunks = [
  "Here is the patch.\n\n", "~~~ts\n", ...code, "~~~\n\n",
  "| Column | Change |\n", "| --- | --- |\n", "| Item | Saved |\n\n", "End of reply.",
];

type Trace = {
  decoded: number[];
  updates: number[];
  frames: number[];
  keys: number[];
  next: number[];
  busy: number[];
};

// Inject only in the disposable page. Time the application's own JSON
// decoding, without consuming a second copy of the stream or saving text.
const probe = `(() => {
  const trace = { decoded: [], updates: [], frames: [], keys: [], next: [], busy: [] };
  const start = performance.now();
  const time = () => performance.now() - start;
  const parse = JSON.parse;
  JSON.parse = function(...args) {
    const item = parse.apply(this, args);
    if (item?.type === "text_delta") trace.decoded.push(time());
    return item;
  };
  const live = document.querySelector("#live");
  let previous = "";
  const observer = new MutationObserver(() => {
    const text = live.querySelector(".markdown")?.textContent;
    if (text && text !== previous) {
      previous = text;
      trace.updates.push(time());
    }
  });
  observer.observe(live, { childList: true, subtree: true, characterData: true });
  const tasks = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) trace.busy.push(entry.duration);
  });
  tasks.observe({ type: "longtask" });
  const keydown = event => event.key !== "Enter" && requestAnimationFrame(() => {
    trace.keys.push(performance.now() - event.timeStamp);
    requestAnimationFrame(() => trace.next.push(performance.now() - event.timeStamp));
  });
  document.addEventListener("keydown", keydown);
  let frame;
  function tick() {
    trace.frames.push(time());
    frame = requestAnimationFrame(tick);
  }
  tick();
  window.stopProbe = () => {
    JSON.parse = parse;
    cancelAnimationFrame(frame);
    document.removeEventListener("keydown", keydown);
    observer.disconnect();
    tasks.disconnect();
    return trace;
  };
})()`;

function report(trace: Trace, sent: number[]) {
  assert.equal(sent.length, chunks.length);
  const { decoded, updates, frames, keys, next, busy } = trace;
  assert.equal(decoded.length, chunks.length, "Unexpected stream fragmentation. Check the fixture and decoder.");
  assert.equal(keys.length, draft.length);
  assert.equal(next.length, draft.length);
  assert.ok(updates.length > 1 && frames.length > 1);
  const max = (values: number[]) => Math.round(Math.max(0, ...values));
  const gaps = (values: number[]) => values.slice(1).map((v, i) => v - values[i]!);
  // Credit updates to the earliest still-pending delta. This interval
  // includes intentional Markdown holds and is not a GPU measurement.
  let cursor = 0;
  const waits: number[] = [];
  for (const update of updates) {
    if (cursor >= decoded.length || decoded[cursor]! > update) continue;
    waits.push(update - decoded[cursor]!);
    while (cursor < decoded.length && decoded[cursor]! <= update) cursor++;
  }
  assert.equal(cursor, decoded.length, "The last delta did not reach the document");
  // Compare intervals by chunk index. The provider and WebView clocks have
  // unrelated origins. Neither a decode nor a DOM update proves a paint.
  const decodeGaps = gaps(decoded);
  const textGaps = gaps(updates);
  const at = decodeGaps.indexOf(Math.max(...decodeGaps));
  const start = textGaps.indexOf(Math.max(...textGaps));
  const first = decoded.find(t => t > updates[start]! && t <= updates[start + 1]!);
  return {
    maxProviderGapMs: max(gaps(sent)),
    providerGapAtMaxDecodeMs: Math.round(sent[at + 1]! - sent[at]!),
    maxTextGapBeforeDecodeMs: first === undefined ? null : Math.round(first - updates[start]!),
    maxTextGapAfterDecodeMs: first === undefined ? null : Math.round(updates[start + 1]! - first),
    deltas: decoded.length, updates: updates.length, firstDeltaMs: Math.round(decoded[0]!),
    firstTextMs: Math.round(updates[0]!), maxDeltaGapMs: max(decodeGaps), maxTextGapMs: max(textGaps),
    maxPendingMs: max(waits), lastDeltaToTextMs: Math.round(updates.at(-1)! - decoded.at(-1)!),
    maxFrameGapMs: max(gaps(frames)), longTasks: busy.length, maxLongTaskMs: max(busy),
    keyToFrameMs: max(keys), last30KeyToFrameMs: max(keys.slice(-30)), keyToSecondFrameMs: max(next),
  };
}

async function measure(page: Page, core: Pick<Served, "api">, box: ReturnType<typeof sandbox>, fake: ReturnType<typeof startFakeProvider>) {
  const post = (path: string, body: object) => core.api(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const session = await post("/api/sessions", {
    provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask",
  });
  assert.equal(session.status, 201);
  const { id } = await session.json() as { id: string };
  await page.locator('#sidebar [data-session="' + id + '"]').getByRole("link").click();
  const input = page.getByLabel("Message", { exact: true });
  await input.waitFor();
  await page.waitForTimeout(1250);
  const sent: number[] = [];
  fake.script({ chunks, chunkDelayMs: 8, onChunkSent: () => sent.push(performance.now()) });
  if (composer) {
    await input.fill("");
    await input.pressSequentially("Benchmark", { delay: 70 });
  }
  await page.evaluate(probe);
  if (composer) await input.press("Enter");
  else assert.equal((await post("/api/sessions/" + id + "/messages", { text: "Benchmark" })).status, 202);
  await page.locator("#live .markdown").first().waitFor();
  await input.pressSequentially(draft, { delay: 22 });
  await page.getByText("End of reply.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send", exact: true }).waitFor();
  await page.waitForTimeout(450);
  const trace = await page.evaluate("window.stopProbe()") as Trace;
  assert.equal(await input.inputValue(), draft);
  assert.equal(await page.locator("#live .markdown pre code").textContent(), code.join(""));
  assert.equal(await page.getByRole("cell", { name: "Saved" }).count(), 1);
  return report(trace, sent);
}

const desktop = process.argv.includes("--desktop");
const system = process.argv.includes("--system-graphics");
assert.ok(!system || desktop, "--system-graphics requires --desktop");
assert.ok(!desktop || !args.length, "Use --system-graphics to compare desktop modes");
assert.ok(!desktop || process.env.QM_CLI, "Set QM_CLI to the portable qm.exe first");
const box = sandbox();
const fake = startFakeProvider();
let core: Served | Awaited<ReturnType<typeof desktopWindow>> | undefined;
let browser: Browser | undefined;
try {
  assert.equal((await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n")).code, 0);
  let page: Page;
  let edge: string;
  let graphics: unknown;
  if (desktop) {
    core = await desktopWindow(box, fake.url, system);
    ({ page, edge, graphics } = core);
  } else {
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    browser = await chromium.launch({ channel: "msedge", args });
    page = await browser.newPage({ viewport: { width: 1360, height: 840 } });
    await page.goto(core.open);
    await page.locator("#sidebar").waitFor();
    edge = browser.version();
    graphics = selected[0]?.[0] ?? "default";
  }
  for (const run of ["first", "repeat"]) {
    const result = await measure(page, core, box, fake);
    console.log(JSON.stringify({ run, edge, graphics, composer, ...result }));
  }
  assert.equal(fake.requests.length, 2);
} finally {
  await browser?.close();
  fake.release();
  try {
    await core?.stop();
  } finally {
    await fake.stop();
    box.cleanup();
  }
}
