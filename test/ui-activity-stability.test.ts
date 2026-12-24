import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve } from "./harness.ts";

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ channel: "msedge" }); });
afterAll(async () => { await browser.close(); });

for (const auto of [true, false]) test(`activity labels do not displace the transcript or Cancel (auto-collapse ${auto})`, async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  await Bun.write(box.home + "/config.json", JSON.stringify({ desktop: { autoCollapseOutput: auto } }));
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  try {
    const jobs = [1, 2, 3].map(n => ({ brief: `Investigate area ${n} of the current project independently.` }));
    fake.script(
      { chunks: [], toolUse: { id: "team", name: "delegate", input: { jobs } } },
      ...jobs.map(job => ({ chunks: ["Working", " done"], match: job.brief, holdLast: true })),
      { chunks: ["Team finished."] },
    );
    await page.goto(core.open);
    const res = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }) });
    const { id } = await res.json() as { id: string };
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    const input = page.locator("#composer textarea");
    await input.fill("Please investigate.\n".repeat(60));
    await input.press("Enter");
    const card = page.locator('.card[data-tool="delegate"]');
    await card.locator('.worker.running').nth(2).waitFor({ state: "attached" });
    expect(await card.getByRole("link").count()).toBe(0);
    expect(await card.locator("summary").first().innerText()).toContain("3 jobs");
    await card.locator("summary").first().click();
    expect(await card.locator(".worker-combined").count()).toBe(1);
    await page.locator(".delegate-workers .running .team-status", { hasText: "Writing" }).nth(2).waitFor();
    await input.fill("keep my draft");
    for (const width of [1280, 1024, 820]) {
      await page.setViewportSize({ width, height: 768 });
      // Fixture worker requests stay pending. Replay the worker's short/long progress labels
      // in the real layout so even a very fast tool can't skip the intermediate frame.
      const delta = await page.locator(".delegate-workers").evaluate(async list => {
        const win = list.ownerDocument.defaultView!;
        const frame = () => new Promise<void>(resolve => win.requestAnimationFrame(() => resolve()));
        const measure = async (action: string) => {
          const strip = list.ownerDocument.querySelector(".activity-card")!;
          for (const status of [...list.querySelectorAll(".team-status"), ...strip.querySelectorAll(".activity-task small")]) status.textContent = action;
          await frame(); await frame();
          const button = list.querySelector(".cancel-worker")!.getBoundingClientRect();
          return [list.getBoundingClientRect().height, button.left, button.top, strip.getBoundingClientRect().height];
        };
        const a = await measure("Writing");
        const b = await measure("Reading · " + "src/very-long-project-directory/".repeat(4));
        await measure("Writing");
        return b.map((value, i) => Math.round(Math.abs(value - a[i]!)));
      });
      expect({ width, delta }).toEqual({ width, delta: [0, 0, 0, 0] });
    }
    expect(await input.inputValue()).toBe("keep my draft");
  } finally {
    fake.release();
    await page.close();
    await core.stop();
    await fake.stop();
    box.cleanup();
  }
}, 60_000);
