/**
 * The live Exchange never scrolls sideways (0.5.15): a long path, URL or token in a reply wraps, and wide
 * blocks (fenced code, tables) scroll in their own box. Tool cards with long paths and outputs fit too.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

let browser: Browser;
let fake: FakeProvider;
let box: Sandbox;
let core: Served;
let id: string;
const post = (path: string, body: unknown = {}) =>
  core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function idle() {
  for (let i = 0; i < 600; i++) {
    const s = ((await (await core.api(`/api/sessions/${id}`)).json()) as any).session;
    if (s.live && !s.live.busy) return;
    await Bun.sleep(10);
  }
}
const long = "D:/Git/quartermaster/src/some/really/deep/folder/structure/that/keeps/going/and/going/without/any/spaces/at/all/file-name-that-is-long.ts";
beforeAll(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  id = ((await (await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" })).json()) as any).id;
  await idle();
  fake.script(
    { chunks: [], toolUse: { id: "t1", name: "shell", input: { command: `Write-Output ${"x".repeat(300)}; Get-ChildItem ${long}` } } },
    { chunks: [], toolUse: { id: "t2", name: "write", input: { path: `deep/${"segment".repeat(25)}/file.txt`, content: `${"y".repeat(400)}\nshort\n` } } },
    { chunks: [], toolUse: { id: "t3", name: "read", input: { path: long } } },
    { chunks: [], toolUse: { id: "t4", name: "edit", input: { path: `deep/${"segment".repeat(25)}/file.txt`, oldText: "short", newText: "w".repeat(300) } } },
    { chunks: [], toolUse: { id: "t5", name: "grep", input: { pattern: "p".repeat(200), path: long } } },
    { chunks: [
      `See https://example.com/${"path-segment-".repeat(20)}end and \`${long}\` here.\n\n`,
      `| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n| ${"wide cell text ".repeat(6)} | ${"x".repeat(80)} | c | d | e | f |\n\n`,
      `| Finding | Red | Green |\n|---|---|---|\n| ${"A long explanation with several words. ".repeat(5)} | Failed at \`tiers[0].accrualMethod\` | Fixed and verified |\n\n`,
      `| # | Note |\n|---|---|\n| 1 | ${"A long explanation with several words. ".repeat(5)} |\n\n`,
      "```\n" + "z".repeat(500) + "\n```\n\n",
      `Unbroken: ${"q".repeat(300)}\n\n> ${"quoted-unbroken-".repeat(20)}\n\n- item \`${"k".repeat(150)}\`\n`,
    ] },
  );
  await post(`/api/sessions/${id}/messages`, { text: `Message with a long token ${"m".repeat(250)} and path ${long}` });
  await idle();
  browser = await chromium.launch({ channel: "msedge" });
}, 300_000);
afterAll(async () => {
  await browser?.close();
  await core?.stop();
  await fake?.stop();
  box?.cleanup();
});

for (const width of [1100, 1300]) test(`the Exchange fits its width at ${width} px: prose wraps, only code and tables scroll`, async () => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  try {
    await page.goto(core.open);
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    await page.locator("#live .markdown pre").waitFor();
    // Every disclosure open, so folded work is measured too.
    await page.evaluate(`document.querySelectorAll("#live details").forEach((d) => { d.open = true; })`);
    const found = (await page.evaluate(`(() => {
      const live = document.querySelector("#live");
      const edge = live.getBoundingClientRect().right;
      const sticking = [];
      for (const e of live.querySelectorAll(".markdown :is(p, li, blockquote), .markdown :not(pre) > code, .item.user, .card")) {
        if (e.getBoundingClientRect().right > edge + 1 || (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "visible")) sticking.push(e.tagName.toLowerCase() + "." + e.className + ": " + (e.textContent ?? "").slice(0, 40));
      }
      const own = [...live.querySelectorAll(".markdown pre, .markdown table")].map((e) => getComputedStyle(e).overflowX);
      return { sideways: live.scrollWidth - live.clientWidth, overflowX: getComputedStyle(live).overflowX, sticking, own };
    })()`)) as { sideways: number; overflowX: string; sticking: string[]; own: string[] };
    const table = page.getByRole("table").filter({ hasText: "Finding" });
    for (const w of [width, 768, 360]) {
      await page.setViewportSize({ width: w, height: 800 });
      const overflow = await table.evaluate(node => [node, ...node.querySelectorAll("th,td")].map(e => e.scrollWidth - e.clientWidth));
      expect(Math.max(...overflow)).toBeLessThanOrEqual(1);
    }
    const number = page.getByRole("table").filter({ hasText: "Note" }).locator("td").first();
    expect(await number.evaluate(cell => cell.getBoundingClientRect().width)).toBeLessThan(60);
    expect(found.overflowX).toBe("hidden");
    expect(found.sideways).toBe(0);
    expect(found.sticking).toEqual([]);
    expect(found.own.every((x) => x === "auto")).toBe(true);
  } finally {
    await page.close();
  }
}, 120_000);
