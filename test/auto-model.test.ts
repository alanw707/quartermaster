import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { routeModel } from "../src/auto-model.ts";
import { autoProblem, type AutoCandidate } from "../src/model-roles.ts";
import type { RunFile } from "../src/eval/run.ts";
import { sandbox, serve, type Sandbox } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

const allow = [
  { model: "anthropic/claude-sonnet-4-5", run: "sonnet" },
  { model: "anthropic/claude-haiku-4-5", run: "haiku" },
];
const input = { current: allow[0]!.model, context: 100, cached: 0, draft: 500 };
const available = () => true;

// Synthetic run files in a disposable home. No provider needed for ranking.
function sample(entry: AutoCandidate): RunFile {
  const [provider, model] = entry.model.split("/");
  return {
    format: 1, id: entry.run, provider, model, paid: true, endedAt: "2026-12-12T10:00:00Z",
    settings: { trials: 2 }, harness: { commit: "abcd" },
    tasks: [{ name: "edit", hash: "h", revision: "r" }],
    trials: [1, 2].map(trial => {
      const pass = entry.run === "sonnet" || trial === 1;
      return { trial, task: "edit", taskHash: "h", outcome: pass ? "completed" : "failed", verified: pass,
        requests: 1, tokens: { input: 5000, output: 100, cacheRead: 0, cacheWrite: 0 },
        durationMs: entry.run === "sonnet" ? 100 : 1200 };
    }),
  } as unknown as RunFile;
}

test("the three objectives use comparable verified work, latency and the cost of failed attempts", () => {
  const cheap = routeModel(allow, "economy", input, available, sample);
  expect(cheap.run).toBe("haiku");
  expect(cheap.note).toContain("1/2 verified");
  expect(cheap.estimate).toBeCloseTo(0.0122, 8);
  expect(routeModel(allow, "quality", input, available, sample).run).toBe("sonnet");
  expect(routeModel(allow, "balanced", input, available, sample).run).toBe("sonnet");
  expect(routeModel(allow, "economy", { ...input, context: 50000, cached: 50000 }, available, sample).run).toBe("sonnet");
});

test("reject non-comparable runs, stale destinations, missing login, mismatched plans and insufficient capacity", () => {
  expect(autoProblem(allow)).toBeUndefined();
  expect(autoProblem([{ model: allow[0]!.model, run: "../other" }])).toBeDefined();
  expect(autoProblem([allow[0], allow[0]])).toBeDefined();
  expect(() => routeModel(allow, "economy", input, () => false, sample)).toThrow("login");
  expect(() => routeModel(allow, "economy", { ...input, draft: 200000 }, available, sample)).toThrow("context");
  expect(() => routeModel(allow, "economy", input, available, e => ({ ...sample(e), model: "wrong" }))).toThrow("mismatched");
  expect(() => routeModel(allow, "economy", input, available, e => {
    const r = sample(e);
    r.harness.commit = e.run;
    return r;
  })).toThrow("same tasks");
  expect(() => routeModel([allow[0]!, { model: "codex/gpt-6-luna", run: "codex" }], "economy", input, available, sample)).toThrow("notional");
});

async function setup(box: Sandbox, project = false, pin = false) {
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const folder = project ? join(box.work, ".quartermaster") : box.home;
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "config.json"), JSON.stringify({ models: { auto: allow, ...(pin ? { pin: allow[0]!.model } : {}) } }));
  for (const entry of allow) {
    const dir = join(box.home, "evals", "runs", entry.run);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "run.json"), JSON.stringify(sample(entry)));
  }
}

const run = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];
test("CLI Auto is explicit, records why before dispatch, rechecks each draft and can be turned off", async () => {
  const box = sandbox(), fake = startFakeProvider();
  try {
    await setup(box);
    fake.script({ chunks: ["Chosen."] }, { chunks: ["Manual."] });
    const out = await box.run(run, "/auto economy\nrewrite\n/auto off\nnext\n", { QM_ANTHROPIC_BASE_URL: fake.url });
    expect(out.code).toBe(0);
    expect(fake.requests).toHaveLength(2);
    const events = box.records()[0]!;
    const changed = events.filter(e => e.type === "model_changed");
    expect(changed[0]).toMatchObject({ model: "claude-haiku-4-5", reason: { kind: "auto", run: "haiku", objective: "economy" } });
    expect(changed[1]?.reason).toEqual({ kind: "developer" });
    expect(events.filter(e => e.type === "model_routed")).toHaveLength(1);
    expect(changed[0]!.seq).toBeLessThan(events.find(e => e.type === "request")!.seq);
    expect(out.stdout + out.stderr).toContain("1/2 verified");
  } finally { await fake.stop(); box.cleanup(); }
});

test("neither a project file nor an active pin can enable automatic switching", async () => {
  for (const project of [true, false]) {
    const box = sandbox(), fake = startFakeProvider();
    try {
      await setup(box, project, !project);
      const out = await box.run(run, "/auto quality\n", { QM_ANTHROPIC_BASE_URL: fake.url });
      expect(out.stderr).toContain("requires an unpinned");
      expect(fake.requests).toHaveLength(0);
      expect(box.records()[0]!.some(event => event.type === "model_changed")).toBe(false);
    } finally { await fake.stop(); box.cleanup(); }
  }
});

test("the desktop chooses locally by keyboard, preserves a draft and lets a manual pick override Auto", async () => {
  const box = sandbox(), fake = startFakeProvider();
  const browser = await chromium.launch({ channel: "msedge" });
  let core;
  try {
    await setup(box);
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(core.open);
    const reply = await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work }) });
    expect(reply.status).toBe(201);
    const { id } = await reply.json() as { id: string };
    await page.locator('#sidebar [data-session="' + id + '"]').getByRole("link").click();
    const draft = page.getByLabel("Message", { exact: true });
    let releaseCatalogue!: () => void;
    const catalogueGate = new Promise<void>(resolve => { releaseCatalogue = resolve; });
    await page.route("**/api/providers/anthropic/models", async route => {
      await catalogueGate;
      await route.continue();
    });
    await draft.fill("preserve this draft");
    const button = page.locator(".model-button");
    await button.press("Enter");
    await page.keyboard.press("ArrowDown");
    const economy = page.getByRole("menuitemradio", { name: /Economy/ });
    expect(await economy.evaluate(item => item === item.ownerDocument.activeElement)).toBe(true);
    releaseCatalogue();
    await page.locator('[role="menuitemradio"][data-model="claude-sonnet-4-5"]').waitFor();
    expect(await economy.evaluate(item => item === item.ownerDocument.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    await page.locator(".model-button", { hasText: "Auto · claude-haiku" }).waitFor();
    expect(await draft.inputValue()).toBe("preserve this draft");
    expect(fake.requests).toHaveLength(0);
    await page.keyboard.press("F5");
    await page.locator(".model-button", { hasText: "Auto · claude-haiku" }).waitFor();
    // Re-read the approved evidence before sending, including after refresh.
    writeFileSync(join(box.home, "evals", "runs", "haiku", "run.json"), JSON.stringify(sample(allow[0]!)));
    await draft.press("Enter");
    await page.getByText(/Incomplete or mismatched evidence/).first().waitFor();
    expect(await draft.inputValue()).toBe("preserve this draft");
    expect(fake.requests).toHaveLength(0);
    await button.click();
    await page.getByRole("menuitemradio", { name: /Keep this model/ }).click();
    await page.locator(".model-button", { hasText: /^claude-haiku/ }).waitFor();
    fake.script({ chunks: ["Kept manually."] });
    await draft.press("Enter");
    await page.getByText("Kept manually.").waitFor();
    expect(fake.requests).toHaveLength(1);
    expect(box.records()[0]!.some(event => event.type === "model_routed")).toBe(false);
  } finally { await browser.close(); await core?.stop(); await fake.stop(); box.cleanup(); }
}, 40_000);

test("refreshing the catalog invalidates Auto's prior context and cached prefix", async () => {
  const box = sandbox(), fake = startFakeProvider();
  let core;
  try {
    await setup(box);
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const post = (path: string, body: object = {}) => core!.api("/api/sessions" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const reply = await post("", { provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work });
    const { id } = await reply.json() as { id: string };
    fake.script({ chunks: ["Done."], usage: { input: 10, cacheRead: 50000, output: 10 } });
    expect((await post("/" + id + "/messages", { text: "hello" })).status).toBe(202);
    for (let n = 0; n < 150 && !box.records()[0]!.some(e => e.type === "turn_usage"); n++) await Bun.sleep(30);
    expect(box.records()[0]!.some(e => e.type === "turn_usage")).toBe(true);
    await Bun.write(join(box.home, "skills", "new-skill", "SKILL.md"), "---\nname: new-skill\ndescription: Fresh\n---\nBody");
    expect((await post("/" + id + "/commands/refresh-skills")).ok).toBe(true);
    expect((await post("/" + id + "/model", { auto: "quality" })).ok).toBe(true);
    expect(box.records()[0]!.findLast(e => e.type === "model_changed")?.reason).toMatchObject({ note: expect.stringContaining("cold estimate"), estimate: expect.any(Number) });
  } finally { await core?.stop(); await fake.stop(); box.cleanup(); }
}, 30000);

test("Auto rechecks the next message and switches away from a model without verified work", async () => {
  const box = sandbox(), fake = startFakeProvider();
  let core;
  try {
    await setup(box);
    fake.script({ chunks: ["Reconsidered."] });
    core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const post = (path: string, body: object) => core!.api("/api/sessions" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const reply = await post("", { provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "ask", cwd: box.work });
    const { id } = await reply.json() as { id: string };
    const picked = await post("/" + id + "/model", { auto: "economy" });
    expect(picked.ok).toBe(true);
    expect(box.records()[0]!.find(e => e.type === "model_changed")?.model).toBe("claude-haiku-4-5");
    const updated = sample(allow[1]!);
    updated.trials[0]!.verified = false;
    writeFileSync(join(box.home, "evals", "runs", "haiku", "run.json"), JSON.stringify(updated));
    expect((await post("/" + id + "/messages", { text: "run it" })).status).toBe(202);
    for (let n = 0; n < 100 && !fake.requests.length; n++) await Bun.sleep(30);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.json).toMatchObject({ model: "claude-sonnet-4-5" });
    expect(box.records()[0]!.filter(e => e.type === "model_changed").at(-1)?.reason).toMatchObject({ kind: "auto", run: "sonnet" });
  } finally { await core?.stop(); await fake.stop(); box.cleanup(); }
});

test("Auto cannot use an unapproved fallback or one authorised only by a project", async () => {
  for (const project of [false, true]) {
    const box = sandbox(), fake = startFakeProvider();
    try {
      await setup(box);
      const from = allow[1]!.model;
      const to = project ? allow[0]!.model : "anthropic/claude-opus-4-7";
      const folder = project ? join(box.work, ".quartermaster") : box.home;
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "config.json"), JSON.stringify({ models: { ...(project ? {} : { auto: allow }), fallbacks: [{ from, to }] } }));
      fake.script({ status: 429, chunks: [], errorType: "rate_limit_error", errorMessage: "limit" }, { chunks: ["Denied."] });
      await box.run(run, "/auto economy\nwork\n", { QM_ANTHROPIC_BASE_URL: fake.url, QM_MAX_RETRIES: "0" });
      expect(fake.requests).toHaveLength(1);
      expect(box.records()[0]!.filter(e => e.type === "model_changed")).toHaveLength(1);
    } finally { await fake.stop(); box.cleanup(); }
  }
});

test("the three manual context profiles never invoke Auto even with an approved list", async () => {
  for (const contextPolicy of ["full", "balanced", "maximum"]) {
    const box = sandbox(), fake = startFakeProvider();
    try {
      await setup(box);
      writeFileSync(join(box.home, "config.json"), JSON.stringify({ models: { auto: allow }, contextPolicy }));
      fake.script({ chunks: ["Manual."] });
      await box.run(run, "hello\n", { QM_ANTHROPIC_BASE_URL: fake.url });
      expect(fake.requests).toHaveLength(1);
      expect(fake.requests[0]?.json).toMatchObject({ model: "claude-sonnet-4-5" });
      expect(box.records()[0]!.some(e => ["model_changed", "model_routed"].includes(e.type))).toBe(false);
    } finally { await fake.stop(); box.cleanup(); }
  }
});
