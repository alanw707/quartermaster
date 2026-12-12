/** Reproducible local workloads. Run with bun scripts/bench-local.ts.
 * No account or model. All files and profiles live under a new temporary root.
 * CPU and RSS cover the Bun process only. Report wall time for child processes. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionBrowser } from "../src/browser/session-browser.ts";
import { typescriptAdapter } from "../src/code/typescript.ts";
import { FileOutputStore } from "../src/context/output-store.ts";
import { choose, DEFAULT_PREVIEW_RULES, textOf } from "../src/context/preview.ts";
import { verifyMemory } from "../src/memory/edit.ts";
import { MemoryIndex } from "../src/memory/index.ts";
import { hashFiles, staleMemories } from "../src/memory/provenance.ts";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "qm-bench-")));
const home = join(root, "home");
const saved = process.env.QM_HOME;
const measurements = new Map<string, number[]>();
const bytes: Record<string, number> = {};
async function timed<T>(name: string, run: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await run();
  const list = measurements.get(name) ?? [];
  list.push(Number((performance.now() - start).toFixed(3)));
  measurements.set(name, list);
  return result;
}

async function outputs() {
  const store = new FileOutputStore(join(root, "outputs"));
  for (const lines of [25, 25_000]) {
    const text = "build step passed, completing dependency checks\n".repeat(lines);
    for (let i = 0; i < 7; i++) {
      const body = text + "final error " + i;
      const stored = await timed("store " + lines, () => store.put(body, {toolName: "shell", toolCallId: lines + "-" + i}));
      const result = await timed("preview " + lines, () => choose({
        toolName: "shell", args: { command: "build" }, cap: 10_000, isError: true,
        stored, details: { exitCode: 1 }, content: [{ type: "text", text: body }],
      }, DEFAULT_PREVIEW_RULES));
      const shown = textOf(result.content);
      assert.ok(shown.includes("final error " + i));
      assert.equal(await timed("retrieve " + lines, () => store.get(stored.sha256)), body);
      bytes["stored " + lines] = statSync(stored.path).size;
      bytes["shown " + lines] = Buffer.byteLength(shown);
    }
  }
}

async function memory() {
  const folder = join(root, ".quartermaster", "memory");
  mkdirSync(folder, { recursive: true });
  for (let i = 0; i < 100; i++) writeFileSync(join(folder, "sample-" + String(i).padStart(6, "0") + ".md"),
    "---\ndescription: sample " + i + "\ntype: project\n---\nUnrelated notes.\n");
  const script = join(root, "build.ts");
  writeFileSync(script, "build(1)");
  const id = "verify-package-abc123";
  writeFileSync(join(folder, id + ".md"),
    '---\ndescription: Package validation recipe\ntype: project\nfiles: ["build.ts"]\n---\nAfter installing dependencies run bun run build, then check the package.\n');
  const recipe = verifyMemory("project", id, root);
  assert.ok(recipe.files[0]?.hash);
  const index = new MemoryIndex(home);
  try {
    await timed("index 101 memories", () => index.refresh(root));
    for (let i = 0; i < 7; i++) {
      const results = await timed("find recipe", () => index.search("package validation recipe", { cwd: root }));
      assert.equal(results[0]?.id, id);
      assert.equal(staleMemories([recipe], hashFiles([recipe]), new Date()).length, 0);
    }
    writeFileSync(script, "build(2)");
    assert.equal((await timed("invalidate recipe", () => staleMemories([recipe], hashFiles([recipe]), new Date()))).length, 1);
  } finally { index.close(); }
}

async function code() {
  const dir = join(root, "ts");
  mkdirSync(dir);
  const source = join(dir, "base.ts");
  writeFileSync(source, "export const sample = 1;\n");
  writeFileSync(join(dir, "tsconfig.json"), '{"include":["*.ts"]}');
  const files = Array.from({length: 100}, (_, i) => join(dir, "use-" + i + ".ts"));
  for (const path of files) writeFileSync(path, 'import { sample } from "./base";\nexport default sample;\n');
  const ts = typescriptAdapter(dir);
  assert.ok(ts);
  try {
    const query = () => ts.references(source, 1, 15);
    assert.equal((await timed("first references", query)).length, 201);
    for (let i = 0; i < 7; i++) {
      const matches = await timed("literal scan", () => [source, ...files].flatMap(path => readFileSync(path, "utf8").match(/\bsample\b/g) ?? []));
      assert.equal(matches.length, 201);
      assert.equal((await timed("warm references", query)).length, 201);
    }
    const file = files[0]!;
    writeFileSync(file, "export default 1;\n");
    ts.filesChanged([{ file, change: "changed" }]);
    assert.equal((await timed("references after edit", query)).length, 199);
  } finally { await ts.stop(); }
}

async function browser() {
  const app = Bun.serve({hostname: "127.0.0.1", port: 0, fetch: () => new Response(
    "<main><h1>Review</h1><button>Save</button></main>", {headers: {"content-type": "text/html"}})});
  const session = new SessionBrowser({sessionId: "bench", profileRoot: join(root, "profiles"), origins: [app.url.origin]});
  try {
    const page = await timed("Edge startup", () => session.page());
    await timed("open local app", () => session.open(app.url.href));
    await page.setViewportSize({width: 1024, height: 768});
    for (let i = 0; i < 7; i++) {
      const text = await timed("accessibility snapshot", () => page.locator("body").ariaSnapshot());
      assert.ok(text.includes("Save"));
      const png = await timed("PNG capture", () => page.screenshot());
      const encoded = await timed("base64 encode", () => png.toString("base64"));
      bytes.snapshot = Buffer.byteLength(text);
      bytes.png = png.length;
      bytes.encoded = encoded.length;
    }
  } finally { app.stop(true); await timed("close Edge", () => session.close()); }
}

try {
  mkdirSync(home);
  process.env.QM_HOME = home;
  await outputs();
  await memory();
  await code();
  await browser();
  console.log(JSON.stringify({ ms: Object.fromEntries(measurements), bytes, cpu: process.cpuUsage(), peakRSSKiB: process.resourceUsage().maxRSS }));
} finally {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(root, { recursive: true, force: true });
}
