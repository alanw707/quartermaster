import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";

import { fillPlainText, SessionBrowser, type ConsoleEntry } from "./session-browser.ts";
import { DEFAULT_ORIGINS, originAllowed } from "./origins.ts";
import { storeScreenshot, type StoredScreenshot } from "./tool.ts";
import type { CheckConfig } from "../checks/config.ts";
import type { CheckResult } from "../checks/run.ts";
import { tailOf } from "../checks/run.ts";
import type { OutputStore } from "../context/output-store.ts";
import { visualProblem, type Visual } from "./visual-config.ts";

export { visualProblem, type Visual };

export type VisualEvidence = {
  actual?: StoredScreenshot;
  expected?: StoredScreenshot;
  difference?: number;
  console: ConsoleEntry[];
  steps: number;
  /** Wall time from the first close request until browser and profile cleanup finish. */
  cleanupMs?: number;
  refused: string[];
};

function decode(data: Buffer) {
  if (data.length < 24 || data.readUInt32BE(16) > 4096 || data.readUInt32BE(20) > 4096) throw Error("Invalid or oversized baseline");
  const {PNG} = require("pngjs") as typeof import("pngjs");
  return PNG.sync.read(data);
}

export function pixelDifference(before: Buffer, after: Buffer): number {
  const a = decode(before), b = decode(after);
  if (a.width !== b.width || a.height !== b.height) throw Error("Viewport dimensions differ from baseline");
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) if (a.data.readUInt32LE(i) !== b.data.readUInt32LE(i)) changed++;
  return changed / (a.width * a.height);
}

export async function runVisual(check: CheckConfig, cwd: string, options: {
  dir: string; store: OutputStore; signal?: AbortSignal; origins?: readonly string[] | null;
}): Promise<CheckResult> {
  const spec = check.visual!;
  const started = Date.now();
  const visual: VisualEvidence = { console: [], steps: 0, refused: [] };
  const origins = options.origins ?? DEFAULT_ORIGINS;
  const browser = new SessionBrowser({ sessionId: "check", origins, onRefused: url => visual.refused.push(url),
    ...(spec.viewport ? { viewport: spec.viewport } : {}) });
  let timedOut = false;
  let closingAt: number | undefined;
  const close = () => {
    closingAt ??= performance.now();
    return browser.close();
  };
  const timer = setTimeout(() => { timedOut = true; void close(); }, check.timeoutSeconds * 1000);
  options.signal?.addEventListener("abort", close, { once: true });
  const messages: string[] = [];
  try {
    if (options.signal?.aborted) throw Error("Interrupted");
    if (!originAllowed(spec.url, origins)) {
      visual.refused.push(spec.url);
      throw Error("Origin not approved");
    }
    const { status } = await browser.open(spec.url);
    if (status && status >= 400) throw Error("HTTP " + status);
    const page = await browser.page();
    page.setDefaultTimeout(Math.min(10000, check.timeoutSeconds * 1000));
    for (const step of spec.steps ?? []) {
      const element = page.locator(step.selector);
      if (step.action === "click") await element.click();
      else await fillPlainText(element, step.text);
      visual.steps++;
    }
    if (spec.expectText) {
      try { await page.getByText(spec.expectText, {exact: true}).first().waitFor({ state: "visible", timeout: 3000 }); }
      catch { messages.push("Expected visible text: " + spec.expectText); }
    }
    const png = await page.screenshot({ animations: "disabled", caret: "hide" });
    visual.actual = storeScreenshot(options.dir, png);
    if (spec.baseline) {
      const root = resolve(cwd, ".quartermaster", "visual");
      const file = realpathSync(join(root, spec.baseline));
      const rel = relative(realpathSync(cwd), file);
      if (isAbsolute(rel) || rel.startsWith("..") || relative(root, file) !== spec.baseline || statSync(file).size > 32 * 1024 * 1024) throw Error("Invalid visual baseline path or size");
      const before = readFileSync(file);
      visual.expected = storeScreenshot(options.dir, before);
      visual.difference = pixelDifference(before, png);
      if (visual.difference > (spec.threshold ?? 0)) messages.push("Changed pixels: " + (visual.difference * 100).toFixed(3) + "% exceeds " + ((spec.threshold ?? 0) * 100) + "%");
    }
  } catch (error) {
    messages.push((error as Error).message.split("\n")[0]!);
    if (browser.started && !visual.actual && !timedOut && !options.signal?.aborted) {
      try { visual.actual = storeScreenshot(options.dir, await (await browser.page()).screenshot({timeout: 1500})); } catch { /* Preserve the original error. */ }
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", close);
    visual.console = browser.takeConsole().entries.filter(e => e.type === "error" || e.type === "pageerror" || e.type === "warning");
    await close();
    visual.cleanupMs = Math.round(performance.now() - closingAt!);
  }
  if (visual.refused.length) messages.push("Blocked navigation outside approved origins.");
  const output = messages.join("\n") || "Visual check passed.";
  return { visual, output, tail: tailOf(output), durationMs: Date.now() - started, outputRef: options.store.put(output).sha256,
    ...(options.signal?.aborted ? { interrupted: true } : timedOut ? { timedOut: true } : { exitCode: messages.length ? 1 : 0 }) };
}

