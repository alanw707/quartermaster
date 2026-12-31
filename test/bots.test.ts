import { expect, test } from "bun:test";
import { chromium } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";
import { BOT_NAMES } from "../src/bot-names.ts";
import { botProfile } from "../src/bots.ts";

const model = "claude-sonnet-4-5";
const login = "sk-ant-test-0000-not-a-real-key\n";

test("normal sessions retain editing tools; only the requested built-in bot is applied", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], login);
    const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    try {
      const start = (bot?: unknown) => core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "anthropic", model, permissionLevel: "yolo", cwd: box.work, workIn: "folder", bot }) });
      for (const bad of ["__proto__", "../scribe", false, null]) expect((await start(bad)).status).toBe(400);
      for (const name of [...Object.keys(BOT_NAMES), undefined]) {
        const response = await start(name);
        expect(response.status).toBe(201);
        const { id } = await response.json() as { id: string };
        const record = box.records().find(events => events[0]?.sessionId === id)![0]!;
        expect(record.bot).toBe(name);
        const tools = record.tools as { name: string; parameters: unknown }[];
        const names = tools.map(tool => tool.name);
        if (!name) {
          expect(names).toContain("edit");
          expect(names).toContain("shell");
          continue;
        }
        expect(names).toContain("read");
        expect(names).toContain("delegate");
        expect(names.filter(n => ["shell", "edit", "rename", "write", "browser", "job", "web_search"].includes(n))).toEqual([]);
        const schema = JSON.stringify(tools.find(t => t.name === "delegate")!.parameters);
        expect(schema).toContain("Required for bot sessions.");
        if (name === "scribe") {
          expect(schema).toContain("editor");
          expect(schema).not.toContain("debugger");
          expect(record.systemPrompt).toContain(botProfile("scribe").persona.text);
        }
      }
      expect(fake.requests.length).toBe(0);
    } finally { await core.stop(); }
  } finally { await fake.stop(); box.cleanup(); }
}, 60000);

test("CLI bot enforces named specialist delegation even under yolo, including after continue", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  try {
    await box.run(["login", "anthropic"], login);
    const env = { QM_ANTHROPIC_BASE_URL: fake.url };
    const run = ["run", "--provider", "anthropic", "--model", model, "--permissions", "yolo", "--bot"];
    expect((await box.run([...run, "invalid"], "", env)).code).toBe(1);
    const attempt = (id: string, agent?: string) => ({ chunks: [], toolUse: { id, name: "delegate", input: { jobs: [{ brief: "inspect", agent }] } } });
    fake.script(attempt("unnamed"), { chunks: ["Stopped."] });
    expect((await box.run([...run, "scribe"], "Check docs\n", env)).code).toBe(0);
    const id = String(box.records()[0]![0]!.sessionId);
    fake.script(attempt("other", "debugger"), { chunks: ["Still stopped."] });
    expect((await box.run(["run", "--continue", id], "Again\n", env)).code).toBe(0);
    expect(box.records()).toHaveLength(1);
    const results = JSON.stringify(box.records()[0]!.filter(e => e.type === "tool_result"));
    expect(results).toContain("require a listed specialist");
    expect(results).toContain("there is no agent");
  } finally { await fake.stop(); box.cleanup(); }
}, 60000);

test("the new-session selector starts in Normal and sends the chosen bot", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], login);
  const core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(core.open);
    await page.getByRole("link", { name: "New session" }).first().click();
    const mode = page.getByLabel("Session mode", { exact: true });
    expect(await mode.inputValue()).toBe("");
    await page.getByLabel("Provider", { exact: true }).selectOption("anthropic");
    await page.getByLabel("Model", { exact: true }).selectOption(model);
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 760 });
      await mode.selectOption("lookout");
      await page.getByText("Bots read and suggest.", { exact: false }).waitFor();
      expect(await mode.evaluate(el => {
        const root = el.ownerDocument.documentElement;
        return root.scrollWidth <= root.clientWidth;
      })).toBe(true);
    }
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await page.getByRole("button", { name: "Session menu" }).waitFor();
    expect(box.records()[0]![0]!.bot).toBe("lookout");
    await page.getByRole("link", { name: "New session" }).first().click();
    expect(await mode.inputValue()).toBe("");
  } finally { await browser.close(); await core.stop(); await fake.stop(); box.cleanup(); }
}, 60000);
