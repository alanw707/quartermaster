import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The workflow gate in the app (milestone thirteen, ticket 04), driven in the installed Edge through
 * Playwright against the real `qm serve`: a stage waiting for approval shows its prompt above the
 * composer, the session list says it waits, and Approve (the developer's press) starts the next stage.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const GATED = "## draft\ngate: approval\n\nDraft the change.\n\n## finish\nFinish it.\n";

let browser: Browser;
let page: Page;
let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeAll(async () => {
  browser = await chromium.launch({ channel: "msedge" });
});

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
  mkdirSync(join(box.work, ".quartermaster", "workflows"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "workflows", "gated.md"), GATED);
  page = await browser.newPage();
});

afterEach(async () => {
  fake.release();
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

test("a gate shows above the composer; Reject reopens the stage, Approve starts the next one", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "d1", name: "stage_done", input: { summary: "Drafted." } } },
    { chunks: ["Drafted."] },
    { chunks: [], toolUse: { id: "d2", name: "stage_done", input: { summary: "Shorter." } } },
    { chunks: ["Shorter now."] },
    { chunks: ["Finished the change."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const response = await core.api("/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }),
  });
  const id = ((await response.json()) as any).id;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();

  // Started from the composer, as the developer types it.
  const composer = page.locator("#composer textarea");
  await composer.fill("/workflow gated");
  await composer.press("Enter");

  const gate = page.locator(".workflow-gate");
  await gate.waitFor();
  expect(await gate.locator(".gate-question").textContent()).toBe('Workflow "gated": stage "draft" is done and waits for your approval.');
  expect(await gate.getAttribute("data-stage")).toBe("draft");
  await item.locator(".status", { hasText: "waiting for approval of stage draft" }).waitFor();
  await page.waitForFunction(`!document.querySelector(".workflow-gate button.approve").disabled`);

  // Rejected: the stage is open again; the developer says why, and the model claims it again.
  await gate.getByRole("button", { name: "Reject" }).click();
  await gate.waitFor({ state: "detached" });
  await page.locator(".item.workflow.gate-rejected").waitFor();
  await composer.fill("make it shorter");
  await composer.press("Enter");
  await gate.waitFor();
  await page.waitForFunction(`!document.querySelector(".workflow-gate button.approve").disabled`);

  await gate.getByRole("button", { name: "Approve" }).click();
  await gate.waitFor({ state: "detached" });
  await page.locator(".item.workflow.gate-approved").waitFor();
  await page.locator("#live").getByText("Finished the change.").waitFor();
  expect(await page.locator(".item.workflow", { hasText: 'stage "finish" started' }).count()).toBe(1);

  const events = box.records()[0]!;
  expect(events.filter((e) => e.type === "workflow_gate").map((e: any) => [e.decision, e.by, e.via])).toEqual([
    ["rejected", "developer", "app"],
    ["approved", "developer", "app"],
  ]);
}, 60_000);
