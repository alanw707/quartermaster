/**
 * PROTOTYPE (calm exchange, milestone six): seed a throwaway Quartermaster home with one
 * live session that has real-looking turns (tool calls, a wide markdown table,
 * a list, code), an end, a continue and a model switch, then screenshot the
 * chat panel for each `?variant=` in light and dark.
 *
 *   bun run .scratch/minimal-chat/shoot.ts .scratch/calm-exchange/shots current
 *   bun run .scratch/minimal-chat/shoot.ts .scratch/calm-exchange/shots current A B
 *
 * Uses the tests' sandbox and fake provider: no real provider, no real home.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { startFakeProvider } from "../../test/fake-provider.ts";
import { loginToFakeCodex, startFakeCodex } from "../../test/fake-codex.ts";
import { sandbox, serve } from "../../test/harness.ts";

const out = resolve(process.argv[2] ?? ".scratch/calm-exchange/shots");
const variants = process.argv.slice(3).length ? process.argv.slice(3) : ["current"];
const schemes = (process.env.SCHEMES ?? "dark,light").split(",") as ("light" | "dark")[];
mkdirSync(out, { recursive: true });
const KEY = "sk-ant-test-0000-not-a-real-key";
const MODEL = "claude-sonnet-4-5";

const fake = startFakeProvider();
const box = sandbox();
await box.run(["login", "anthropic"], KEY + "\n");
await Bun.write(`${box.work}/src/live-sessions.ts`, "export class LiveSession {\n  end() {}\n}\n");
await Bun.write(`${box.work}/src/permission-rules.ts`, "export function save() {}\n");
// Codex too: its models offer two context windows, so the composer's context control shows.
const codex = startFakeCodex();
await loginToFakeCodex(box, codex);
const env = { QM_ANTHROPIC_BASE_URL: fake.url, ...codex.env };
const core = await serve(box, env);
const post = (path: string, body: unknown = {}) => core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const idle = async (id: string) => {
  for (let i = 0; i < 400; i++) {
    const s = (await core.json(`/api/sessions/${id}`)).session;
    if (s.live && !s.live.busy) return;
    await Bun.sleep(50);
  }
};

const TABLE = [
  "Quartermaster is well organized: the Bun CLI, local API, and Preact UI have clear boundaries, and the integration tests cover real CLI and server behaviour with fake providers. I'd focus on reliability at those boundaries rather than a broad refactor.\n\n",
  "| Priority | Finding | Suggested improvement |\n|---|---|---|\n",
  "| High | **Shutdown can skip cleanup.** `LiveSession.end()` marks the session ended before awaiting the running turn. If that wait or the final record write throws, streams and registry entries are left open, and a retry returns immediately. | Have concurrent callers share one shutdown promise, and put stream, registry, login, and server cleanup on paths that run even when recording fails. Add a fault-injection test. |\n",
  "| High | **Saving permission rules can corrupt the file or lose an update.** `permission-rules.ts` writes directly to the destination. An interrupted write can leave invalid JSON. | Use atomic replacement and lock the entire read–modify–write operation. The [credential store](https://example.com) is a useful local precedent. |\n",
  "| Medium | **API types drift between server and UI.** Live events are typed twice. | Start with a shared discriminated union for live events and session-detail responses. |\n\n",
  "Want me to start with the shutdown path?",
];

async function seed(): Promise<string> {
  const r = await post("/api/sessions", { provider: "anthropic", model: MODEL, cwd: box.work, permissionLevel: "yolo" });
  const id = ((await r.json()) as any).id;
  await idle(id);
  // Turn 1: reads, a search, then the wide table.
  fake.script(
    { chunks: ["Let me look at the session code."], toolUse: { id: "toolu_1", name: "read", input: { path: "src/live-sessions.ts" } }, usage: { input: 4200, output: 60 } },
    { chunks: [], toolUse: { id: "toolu_2", name: "read", input: { path: "src/permission-rules.ts" } }, usage: { input: 4400, output: 40 } },
    { chunks: [], toolUse: { id: "toolu_3", name: "shell", input: { command: "git log --oneline -5" } }, usage: { input: 4500, output: 40 } },
    { chunks: TABLE, usage: { input: 4800, output: 400 } },
  );
  await post(`/api/sessions/${id}/messages`, { text: "analyze codebase, make suggestions on improvements" });
  await Bun.sleep(150);
  await Bun.sleep(300);
  await idle(id);
  // Turn 2: a list and code.
  fake.script(
    { chunks: [], toolUse: { id: "toolu_4", name: "edit", input: { path: "src/permission-rules.ts", oldText: "export function save() {}", newText: "export async function save() {\n  await withLock(path, write);\n}" } }, usage: { input: 5000, output: 80 } },
    {
      chunks: [
        "Implemented changes for all findings:\n\n",
        "- **Shutdown:** concurrent callers share one shutdown promise. A failed record write no longer prevents stream and registry cleanup.\n",
        "- **Permission rules:** saving and removing rules now use a cross-process lock and atomic file replacement.\n",
        "- **API typing:** the server and UI now share types for live events.\n\n",
        "```ts\nexport async function save(rules: Rule[]): Promise<void> {\n  await withLock(path, () => writeAtomic(path, JSON.stringify(rules)));\n}\n```\n\n",
        "Typecheck passed for core and UI. **86 focused tests passed.** The full suite was not rerun.",
      ],
      usage: { input: 5200, output: 300 },
    },
  );
  await post(`/api/sessions/${id}/messages`, { text: "Let's address the recommended findings" });
  await Bun.sleep(150);
  await Bun.sleep(300);
  await idle(id);
  // End, continue, switch the model's thinking: the meta lines.
  await post(`/api/sessions/${id}/end`);
  await Bun.sleep(500);
  await post(`/api/sessions/${id}/continue`);
  await idle(id);
  const m = await post(`/api/sessions/${id}/model`, { provider: "anthropic", model: MODEL, thinking: "low" });
  if (m.status !== 200) console.warn("model switch:", m.status, await m.text());
  fake.script({
    chunks: [
      "Yes. I'd prioritize these next:\n\n",
      "1. **Finish the history-performance work.** Session-list and chain aggregation still scan records synchronously. Benchmark them with many large records, then consider cached summaries.\n",
      "2. **Fault-inject the server.** A failing provider mid-stream should leave the session resumable.\n",
    ],
    usage: { input: 5400, output: 120 },
  });
  await post(`/api/sessions/${id}/messages`, { text: "anything else you can suggest" });
  await Bun.sleep(150);
  await Bun.sleep(300);
  await idle(id);
  return id;
}


const browser = await chromium.launch({ channel: "msedge" });

async function shoot(scheme: "light" | "dark", variant: string) {
  const id = await seed();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const tag = `${variant}-${scheme}`;
  const snap = async (name: string, p: Page = page) => {
    await p.waitForTimeout(250);
    await p.screenshot({ path: join(out, `${tag}-${name}.png`) });
  };
  const url = core.open.replace("/#", `/?variant=${variant}&demoContext#`);
  await page.goto(url);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.getByLabel("Message").waitFor();
  await page.locator("#live").getByText("history-performance").waitFor();
  await page.locator("#live").evaluate((v) => (v.scrollTop = 0));
  await snap("1-top");
  await page.locator("#live").evaluate((v) => (v.scrollTop = v.scrollHeight));
  await snap("3-bottom");
  // The composer close up, then its model picker open (the split controls in A and B).
  const composer = async (name: string) => {
    await page.waitForTimeout(250);
    const box = (await page.locator("#composer").boundingBox())!;
    await page.screenshot({ path: join(out, `${tag}-${name}.png`), clip: { x: box.x, y: box.y - 340, width: box.width, height: box.height + 340 } });
  };
  await composer("6-composer");
  const picker = page.locator(".model-button");
  await picker.click();
  await composer("7-picker");
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  // The table, centred.
  await page.locator("#live table").first().scrollIntoViewIfNeeded();
  await page.locator("#live table").first().evaluate((t) => t.scrollIntoView({ block: "center" }));
  await snap("2-table");
  // A turn opened, then a running turn.
  await page.locator("details.worked > summary").first().click();
  await page.locator("#live table").first().evaluate((t) => t.closest(".turn")!.scrollIntoView({ block: "start" }));
  await snap("4-opened");
  await page.locator("details.worked > summary").first().click();
  fake.script({ chunks: ["Looking at the session list"], toolUse: { id: `toolu_r${tag}`, name: "shell", input: { command: "bun test test/sessions.test.ts" } } }, { chunks: ["Still going", " here."], holdLast: true });
  await page.getByLabel("Message").fill("go ahead with 1");
  await page.getByLabel("Message").press("Enter");
  await page.locator("#live").getByText("Still going").waitFor();
  await page.locator("#live").evaluate((v) => (v.scrollTop = v.scrollHeight));
  await snap("5-running");
  fake.release();
  await idle(id);
  // A Codex session: the model, thinking and context controls side by side.
  const r = await post("/api/sessions", { provider: "codex", model: "gpt-6.2-sol", cwd: box.work, permissionLevel: "ask" });
  const cx = ((await r.json()) as any).id;
  await page.locator(`#sidebar [data-session="${cx}"]`).getByRole("link").click();
  await page.locator("#composer .model-button").filter({ hasText: /GPT|gpt/ }).waitFor();
  await composer("8-codex");
  await page.close();
}

try {
  for (const variant of variants) for (const scheme of schemes) await shoot(scheme, variant);
  console.log(`shots in ${out}`);
} finally {
  fake.release();
  await browser.close();
  await core.stop?.();
}
process.exit(0);
