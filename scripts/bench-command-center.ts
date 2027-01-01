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
  native = await desktopWindow(box, fake.url, true, { QM_SUGGESTIONS: "0" });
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
      text: i ? "Check the release notes and settings" : "Review the access and retry changes",
    });
    await eventually("three held workers", () => fake.requests.length === (i + 1) * 4, { timeout: 18000 });
  }
  const menu = page.getByRole("button", { name: "App menu" });
  await menu.click();
  await page.getByRole("link", { name: "Command center" }).click();
  await page.locator(".cc-job").nth(7).waitFor();
  await page.getByRole("button", { name: "Continue conversation" }).click();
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
  const geometry = await page
    .locator(".cc")
    .evaluate((e) => ({
      width: e.clientWidth,
      scrollWidth: e.scrollWidth,
      gl: !!e.querySelector("canvas[data-ready]"),
    }));
  console.log(
    JSON.stringify({ graphics, warm, pct, reduced, geometry, typed: typed === phrase, requests: fake.requests.length }),
  );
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
  for (let attempt = 0; ; attempt++) {
    try {
      box.cleanup();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY" || attempt >= 3) throw error;
      await Bun.sleep(1000);
    }
  }
}
