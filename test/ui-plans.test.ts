import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/** Setting up a run by talking (ADR-0037), in the page against the real `qm serve`: a pick, the model's question, its plan, and Start. */

let browser: Browser, page: Page, fake: FakeProvider, box: Sandbox, core: Served;
beforeAll(async () => { browser = await chromium.launch({ channel: "msedge" }); });
afterAll(async () => { await browser.close(); });
beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(core.open);
});
afterEach(async () => { fake.release(); await page.close(); await core.stop(); await fake.stop(); box.cleanup(); });

const composer = () => page.getByRole("textbox", { name: "Message", exact: true });
const pick = async (name: RegExp) => { await page.getByRole("dialog", { name: "Set up a run" }).getByRole("button", { name }).click(); };
const reply = (plan: unknown, words = "Here is the plan.") => ({ chunks: [`${words}\n\n`, "```qm-plan\n" + JSON.stringify(plan) + "\n```\n"] });
const sent = (n: number) => JSON.stringify(fake.requests[n]!.json.messages.at(-1).content);

async function openLive(): Promise<string> {
  const { id } = await (await core.api("/api/sessions", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" }) })).json() as { id: string };
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await composer().waitFor();
  return id;
}

test("worker cards show the actual model and refuse access beyond the specialist", async () => {
  await openLive();
  const plan = (access?: string) => ({ kind: "workers", goal: "Inspect", workers: [{ agent: "explorer", brief: "Trace", access }] });
  fake.script(reply(plan("write")), reply(plan()));
  await composer().fill("Plan it");
  await composer().press("Enter");
  const start = page.getByRole("button", { name: "Start workers" });
  await page.getByRole("alert").filter({ hasText: "explorer only reads" }).waitFor();
  expect(await start.isDisabled()).toBe(true);
  await composer().fill("Use its default access");
  await composer().press("Enter");
  await page.getByText(/explorer · Reads only · anthropic\//).waitFor();
  expect(await start.isEnabled()).toBe(true);
  expect(fake.requests.length).toBe(2);
}, 30000);

test("a workflow is set up by talking: the model asks, shows the plan, changes it when told, and only Start runs it", async () => {
  const id = await openLive();
  const workflow = (name: string) => ({ kind: "workflow", name: "CSV export", goal: "Add CSV export to reports", steps: [
    { name, instructions: "Read the report code.", approval: true }, { name: "Build", instructions: "Add the export, then run `bun test`.", checks: "all", workers: [{ brief: "Write its tests", access: "write", files: ["test/**"] }] },
  ] });
  fake.script({ chunks: ["Should the file use commas or semicolons? I would use commas."] }, reply(workflow("Look")), reply(workflow("Inspect"), "Renamed."));
  await page.getByRole("button", { name: "Run workflows, goals and workers" }).click();
  await pick(/^Feature/);
  // The pick marks the message; there is nothing to fill in.
  await page.locator(".pick-tag", { hasText: "Feature" }).waitFor();
  expect(await composer().getAttribute("placeholder")).toBe("What is this Feature for?");
  // The focus comes a frame after the mark.
  await page.locator("#field-message:focus").waitFor({ timeout: 5000 });
  await composer().fill("Add CSV export");
  await composer().press("Enter");
  await page.locator("#live").getByText("Should the file use commas").waitFor();
  expect(await page.locator(".pick-tag").count()).toBe(0);
  // The conversation shows the words typed, the model gets how to answer and the workflow to start from.
  expect(await page.locator(".item.user pre").allTextContents()).toEqual(["Add CSV export"]);
  expect(sent(0)).toContain("qm-plan");
  expect(sent(0)).toContain("Define the scope, acceptance criteria and verification plan");

  await composer().fill("Commas");
  await composer().press("Enter");
  const card = page.getByRole("region", { name: "Plan: CSV export" });
  await card.waitFor();
  expect(await page.locator("#live").innerText()).not.toContain('"kind"');
  expect(await card.innerText()).toContain("stops for your approval");
  // This project has no checks set up, so none are promised; commands read as code.
  expect(await card.innerText()).not.toContain("runs all checks");
  expect(await card.locator("code").allTextContents()).toEqual(["bun test"]);
  await composer().fill("Call the first step Inspect");
  await composer().press("Enter");
  await card.filter({ hasText: "Inspect" }).waitFor();
  await card.first().getByText("Replaced by a later plan").waitFor();
  expect(await card.first().getByRole("button", { name: "Start workflow" }).count()).toBe(0);
  // Nothing has run on the model's word.
  expect((await core.json(`/api/sessions/${id}/run`)).desktopRun ?? null).toBeNull();

  await card.last().getByRole("button", { name: "Save workflow" }).click();
  await card.last().getByText("Saved to your workflows").waitFor();
  const folder = join(box.home, "desktop-templates");
  const saved = JSON.parse(readFileSync(join(folder, readdirSync(folder)[0]!), "utf8"));
  expect(saved).toMatchObject({ name: "CSV export", request: "", steps: [{ name: "Inspect", gate: true }, { name: "Build" }] });

  fake.script({ chunks: [], toolUse: { name: "stage_done", id: "first", input: { summary: "Read." } } }, { chunks: ["Ready for review."] });
  await card.last().getByRole("button", { name: "Start workflow" }).click();
  await page.locator(".run-bar[data-status=approval]").waitFor();
  expect((await core.json(`/api/sessions/${id}/run`)).desktopRun.plan).toMatchObject({ name: "CSV export", request: "Add CSV export to reports" });
  await card.last().getByText("Started", { exact: true }).waitFor();

  // It is one of the choices next time, under the developer's own.
  await page.getByRole("button", { name: "Run workflows, goals and workers" }).click();
  await page.getByRole("dialog", { name: "Set up a run" }).locator("section", { hasText: "Yours" }).getByRole("button", { name: /^CSV export/ }).waitFor();
}, 60_000);

test("a goal can be picked with nothing typed, from no session at all; a plan that cannot run is asked for again", async () => {
  fake.script({ chunks: ["What should be true when it is done?"] }, reply({ kind: "goal", goal: "Make it faster" }), reply({ kind: "goal", name: "Speed", goal: "Make it faster", criteria: ["Opens in under 1 s"] }),
    { chunks: ["Done, 0.8 s."] }, { chunks: ['{"verdict":"met","evidence":["0.8 s"]}'] });
  await page.locator("#new-session").click();
  await page.locator("#new-session-form .studio-trigger").click();
  await pick(/^Goal/);
  // No session is shown, so the pick waits in the new-session form.
  await page.locator("#new-session-form .pick-tag", { hasText: "Goal" }).waitFor();
  await page.getByLabel("Provider", { exact: true }).selectOption("anthropic");
  await page.getByLabel("Model", { exact: true }).selectOption("claude-sonnet-4-5");
  await page.getByLabel("Project folder", { exact: true }).fill(box.work);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByText("What should be true when it is done?").first().waitFor();
  expect(sent(0)).toContain("Help me set a goal.");
  await composer().fill("Faster");
  await composer().press("Enter");
  await page.getByText("The goal has no result that can be checked. It cannot be started.").waitFor();
  await page.getByRole("button", { name: "Ask for it again" }).click();
  const card = page.getByRole("region", { name: "Plan: Speed" });
  await card.getByText("Opens in under 1 s").waitFor();
  await card.getByRole("button", { name: "Start goal" }).click();
  await page.locator(".run-bar[data-status=complete]").waitFor();
  await card.getByText("Finished").waitFor();
}, 60_000);

test("a pick can be put away, and one waiting for a session is dropped when the form is left", async () => {
  await openLive();
  await page.locator(".session-start").getByRole("button", { name: /^Delegate/ }).click();
  await page.getByRole("button", { name: "Remove Delegate" }).click();
  fake.script({ chunks: ["Hello."] });
  await composer().fill("hi");
  await composer().press("Enter");
  await page.locator("#live").getByText("Hello.").waitFor();
  expect(sent(0)).not.toContain("qm-plan");
  await page.getByRole("link", { name: "Quartermaster" }).click();
  await page.locator("#new-session").click();
  await page.locator("#new-session-form .studio-trigger").click();
  await pick(/^Goal/);
  await page.locator("#new-session-form .pick-tag").waitFor();
  await page.getByRole("link", { name: "Quartermaster" }).click();
  await page.getByRole("link", { name: "New session" }).click();
  await page.getByLabel("Project folder", { exact: true }).waitFor();
  expect(await page.locator(".pick-tag").count()).toBe(0);
}, 40_000);
