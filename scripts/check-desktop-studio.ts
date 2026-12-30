/** Installed Windows walkthrough. All provider traffic uses disposable local fixtures. */
import { openSettingsPage } from "../test/settings-navigation.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { sandbox } from "../test/harness.ts";
import { screenshot } from "../test/chat-image-fixture.ts";
import { desktopFixtures } from "./desktop-fixtures.ts";

const box = sandbox(),
  fixtures = desktopFixtures(box);
const [, , fake] = fixtures.providers[0];
try {
  const { page, stop } = await fixtures.launch();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = async (name: string) => {
    if (process.env.QM_SHOTS) await page.screenshot({ path: join(process.env.QM_SHOTS, name + ".png") });
  };
  const dlg = page.locator("dialog.studio");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const pick = (name: string) => dlg.getByRole("button", { name, exact: true });
  const message = page.locator("#composer textarea[name=text]");
  try {
    page.setDefaultTimeout(8000);
    await openSettingsPage(page, "Providers");
    await fixtures.signIn(page, "anthropic");
    await fixtures.signIn(page, "codex");
    await page.locator("#sidebar").getByRole("link", { name: "New session" }).click();
    await page.getByLabel("Project folder", { exact: true }).fill(box.work);
    await page.getByLabel("Provider", { exact: true }).selectOption("anthropic");
    await page.getByLabel("Model", { exact: true }).selectOption("claude-sonnet-4-5");
    await button("Start").click();
    await message.fill("Keep my draft");
    await button("Run workflows, goals and workers").click();
    await dlg.waitFor();
    // Three ways to start, then the seven built-in workflows.
    assert.equal(await dlg.locator(".library-item").count(), 10);
    await shot("library");
    const plan = (value: object) => ({ chunks: ["```qm-plan\n" + JSON.stringify(value) + "\n```\n"] });
    const claim = (id: string) => ({ chunks: [], toolUse: { name: "stage_done", id, input: { summary: "Ready." } } });
    await dlg.locator(".library-item").filter({ hasText: "Bugfix" }).click();
    await page.locator(".pick-tag").filter({ hasText: "Bugfix" }).waitFor();
    fake.script(plan({ kind: "workflow", name: "Test repair", goal: "Fix the preview", steps: [
      { name: "Reproduce", instructions: "Find it.", approval: true }, { name: "Repair", instructions: "Fix it." }] }));
    await message.fill("Fix the preview");
    await button("Send").click();
    const card = page.locator(".plan-card").last();
    await card.getByRole("button", { name: "Save workflow" }).click();
    await card.getByText("Saved to your workflows").waitFor();
    await shot("plan");
    fake.script(claim("first"), { chunks: ["Ready for review."] }, claim("second"), { chunks: ["Repaired."] });
    await card.getByRole("button", { name: "Start workflow" }).click();
    await page.locator(".run-bar[data-status=approval]").waitFor();
    await shot("approval");
    await page.locator(".workflow-gate button.approve").click();
    await page.locator(".run-bar[data-status=complete]").waitFor();
    await page.getByRole("button", { name: "Run workflows, goals and workers" }).click();
    await dlg.locator(".library-item").filter({ hasText: "Test repair" }).waitFor();
    await dlg.locator(".library-item").filter({ hasText: "Goal" }).first().click();
    fake.script(plan({ kind: "goal", name: "Check", goal: "Check the project", criteria: ["Inspect the result"] }));
    await message.fill("Check the project");
    await button("Send").click();
    await page.getByRole("button", { name: "Start goal" }).waitFor();
    await message.fill("Keep my draft");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("goal");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 720 });
      await shot("goal-" + width);
      assert(await page.locator("#live").evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
    }
    await page.setViewportSize({ width: 1133, height: 756 });
    fake.script(
      { chunks: ["Started", " holding"], holdLast: true },
      { chunks: ["Inspected."] },
      { chunks: ['{"verdict":"met","evidence":["Inspected the file"]}'] },
    );
    await page.getByRole("button", { name: "Start goal" }).click();
    await page.getByText("Started", { exact: true }).first().waitFor();
    await page.locator(".run-bar").getByText("Progress").click();
    await pick("Pause").click();
    await pick("Resume").waitFor();
    fake.release();
    await pick("Resume").click();
    await dlg.getByText("Inspected the file", { exact: true }).waitFor();
    await shot("progress");
    await page.keyboard.press("Escape");
    await dlg.waitFor({ state: "hidden" });
    assert.equal(await message.inputValue(), "Keep my draft");
    await button("Run workflows, goals and workers").click();
    await dlg.locator(".library-item").filter({ hasText: "Delegate" }).click();
    fake.script(plan({ kind: "workers", name: "Look", goal: "Look around", workers: [{ brief: "Inspect the files" }, { brief: "Review the tests" }] }));
    await button("Send").click();
    await page.getByRole("button", { name: "Start workers" }).waitFor();
    await shot("delegate");
    fake.script({ chunks: ["Files reviewed"] }, { chunks: ["Tests reviewed"] });
    await page.getByRole("button", { name: "Start workers" }).click();
    await page.locator(".run-bar[data-status=complete]").getByText("Reports").click();
    await dlg
      .getByText(/Files reviewed/)
      .first()
      .waitFor();
    await pick("Review worker changes").click();
    await page.locator("#drawer .combined-summary").waitFor();
    await shot("reports");
    // The three plans and their runs. A suggested next message is a request of its own (ADR-0033), and may come or not.
    assert.equal(fake.requests.filter((r) => !JSON.stringify(r.json.messages).includes("Developer's last message")).length, 12);
    await page.locator("#composer .model-button").click();
    await page
      .locator("#model-menu [role=menuitemradio]")
      .filter({ hasText: /6.2.sol/i })
      .first()
      .click();
    await page
      .locator("#composer .model-button")
      .filter({ hasText: /6.2.sol/i })
      .waitFor();
    await page.locator("#composer input[type=file]").setInputFiles({ name: "test.png", mimeType: "image/png", buffer: screenshot });
    await page.getByRole("button", { name: "Remove screenshot 1", exact: true }).waitFor();
    await shot("sol");
    fixtures.providers[2][2].script({ chunks: ["Screenshot received."] });
    await button("Send").click();
    await page.getByText("Screenshot received.", { exact: true }).first().waitFor();
    assert(JSON.stringify(fixtures.providers[2][2].requests[0]!.json.input).includes("input_image"));
    assert.deepEqual(errors, []);
    console.log(
      "Desktop picks, plans by talking, saved workflows, narrow layouts, pause/resume, evidence, draft, two workers, review and Sol image passed.",
    );
  } catch (error) {
    await shot("failure");
    console.error(errors);
    throw error;
  } finally {
    await stop();
  }
} finally {
  await fixtures.stop();
  box.cleanup();
}
