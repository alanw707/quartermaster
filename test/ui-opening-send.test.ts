import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

test("a delayed opening snapshot cannot erase a message sent after it was taken", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage();
    await page.addInitScript(`
      const fetchNow = window.fetch;
      const gate = Promise.withResolvers();
      window.releaseSnapshot = gate.resolve;
      window.fetch = async (...args) => {
        const response = await fetchNow(...args);
        if (!response.url.endsWith('/api/live/events')) return response;
        const stream = response.body.pipeThrough(new TransformStream({
          async transform(bytes, controller) {
            if (new TextDecoder().decode(bytes).includes('stream_opened')) {
              window.snapshotReady = true;
              await gate.promise;
            }
            controller.enqueue(bytes);
          }
        }));
        return new Response(stream, { headers: response.headers });
      };`);
    await page.goto(core.open);
    const res = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" }) });
    const { id } = await res.json() as { id: string };
    await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
    await page.waitForFunction("window.snapshotReady");
    fake.script({ chunks: ["Alpha is done."] });
    const input = page.getByRole("textbox", { name: "Message", exact: true });
    await input.fill("go alpha");
    const sent = page.waitForResponse(r => r.url().endsWith(`/sessions/${id}/messages`));
    await input.press("Enter");
    expect((await sent).ok()).toBe(true);
    const live = page.locator("#live");
    await live.getByText("go alpha", { exact: true }).waitFor();
    await page.evaluate("window.releaseSnapshot()");
    await live.getByText("Alpha is done.").waitFor();
    expect(await live.getByText("go alpha", { exact: true }).count()).toBe(1);
    expect(fake.requests).toHaveLength(1);
  } finally {
    await browser.close();
    await core.stop();
    await fake.stop();
    box.cleanup();
  }
}, 30000);
