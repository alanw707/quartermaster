import { sandbox, eventually } from "../test/harness.ts";
import { startFakeProvider } from "../test/fake-provider.ts";
import { desktopWindow } from "./bench-webview.ts";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
const box = sandbox();
const fake = startFakeProvider(120);
let native: Awaited<ReturnType<typeof desktopWindow>> | undefined;
try {
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  native = await desktopWindow(box, fake.url, true, { QM_SUGGESTIONS: "0" }, false, undefined, "center");
  const { page, graphics, api } = native;
  page.setDefaultTimeout(10000);
  const post = async (path: string, body: unknown) => {
    const r = await api(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw Error(await r.text());
    return r.json() as Promise<any>;
  };
  const compare = process.env.QM_COMPARE === "1";
  const projects = ["Harbor", "Juniper"];
  const titles = [
    "Review permissions",
    "Trace retry limits",
    "Check test coverage",
    "Inspect the settings",
    "Find unused styles",
    "Review the release guide",
  ];
  for (let i = 0; i < 2; i++) {
    const cwd = join(box.work, projects[i]!);
    mkdirSync(cwd);
    const { id } = await post("/api/sessions", {
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      mode: "lead",
      permissionLevel: "ask",
      cwd,
    });
    const jobs = titles.slice(3 * i, 3 * i + 3).map((title) => ({ brief: title, title, agent: "explorer" }));
    fake.script(
      { chunks: [], toolUse: { id: "batch" + i, name: "delegate", input: { jobs } } },
      ...jobs.map((j) => ({ match: j.brief, chunks: ["Inspecting", "Finished"], holdLast: true })),
    );
    await post("/api/sessions/" + id + "/messages", {
      text:
        (i ? "Check the release notes and settings" : "Review the access and retry changes") +
        (compare
          ? "\n" + Array.from({ length: 80 }, (_, n) => "Check " + (n + 1) + " in the release checklist").join("\n")
          : ""),
    });
    await eventually("three held workers", () => fake.requests.length === (i + 1) * 4, { timeout: 18000 });
  }
  await page.getByRole("region", { name: "Command center" }).waitFor();
  await page.locator('.cc-globe[data-lights="8"]').waitFor();
  const focus = page.getByRole("button", { name: "Focus", exact: true });
  if (await focus.getAttribute("aria-pressed") === "false") await focus.click();
  if (await page.locator(".cc-agents").count()) throw Error("Unexpected activity panel");
  const field = page.locator(".cc #field-message");
  await field.waitFor();
  await page.waitForTimeout(1500);
  const client = await page.context().browser()!.newBrowserCDPSession();
  const cpu = async () =>
    ((await client.send("SystemInfo.getProcessInfo")).processInfo as any[])
      .filter((p) => p.type === "renderer")
      .reduce((n, p) => n + p.cpuTime, 0);
  await field.blur();
  const sample = async () => {
    const c = await cpu(),
      t = performance.now();
    await page.waitForTimeout(6000);
    const pct = (100000 * ((await cpu()) - c)) / (performance.now() - t);
    return pct;
  };
  const trace = await page.context().newCDPSession(page);
  await trace.send("Performance.enable");
  const metrics = async () =>
    Object.fromEntries(
      (await trace.send("Performance.getMetrics")).metrics
        .filter((m) => /TaskDuration|LayoutCount|ScriptDuration|RecalcStyleCount|JSHeapUsedSize|Nodes/.test(m.name))
        .map((m) => [m.name, m.value]),
    );
  console.log("start", await metrics());
  const warm = await sample();
  console.log("warm", warm, await metrics());
  const pct = await sample();
  console.log("steady", pct, await metrics());
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(500);
  const reduced = await sample();
  console.log("still", reduced, await metrics());
  await trace.detach();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const phrase = "Double check access before release";
  await field.pressSequentially(phrase, { delay: 10 });
  const typed = await field.inputValue();
  const geometry = await page.locator(".cc").evaluate((e) => ({
    width: e.clientWidth,
    scrollWidth: e.scrollWidth,
    gl: !!e.querySelector("canvas[data-ready]"),
  }));
  console.log(
    JSON.stringify({ graphics, warm, pct, reduced, geometry, typed: typed === phrase, requests: fake.requests.length }),
  );
  if (compare) {
    const measure = async (selector: string) => {
      const input = page.locator("#field-message");
      await input.waitFor();
      const samples = [];
      for (let rep = 0; rep < 3; rep++) {
        await input.fill("");
        const start = performance.now();
        await input.pressSequentially(phrase);
        const typingMs = performance.now() - start;
        if ((await input.inputValue()) !== phrase) throw Error("Typed text changed");
        const scrollMs = await page.locator(selector).evaluate(async (pane) => {
          const frame = () =>
            new Promise<number>((resolve) => pane.ownerDocument.defaultView!.requestAnimationFrame(resolve));
          const range = pane.scrollHeight - pane.clientHeight;
          if (range < 100) throw Error("Missing scroll fixture");
          const start = await frame();
          for (let i = 0; i <= 60; i++) {
            pane.scrollTop = (range * i) / 60;
            await frame();
          }
          return (await frame()) - start;
        });
        samples.push({ typingMs, scrollMs });
      }
      console.log(selector, JSON.stringify(samples));
    };
    await measure(".cc-thread");
    await page.locator(".cc-top").getByText("Sessions", { exact: true }).click();
    await page.locator("#tabbar [aria-pressed]").first().click();
    await measure("#live");
  } else
    await page.screenshot({
      path: process.env.TEMP + "/command-center-webview-" + (process.env.QM_TEST_DISABLE_GPU || "0") + ".png",
    });
  await client.detach();
  if (typed !== phrase || geometry.width < geometry.scrollWidth || fake.requests.length !== 8)
    throw Error("native check failed");
} finally {
  fake.release();
  await Bun.sleep(1200);
  await native?.stop();
  await fake.stop();
  // The Windows shell helper can retain the fixture directory for up to 60s.
  await eventually("desktop fixture released", () => {
    try { box.cleanup(); return true; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
      return false;
    }
  }, { timeout: 70000, interval: 500 });
}
