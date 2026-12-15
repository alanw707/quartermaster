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
    assert.equal(await dlg.locator(".library-item").count(), 7);
    await shot("library");
    await dlg.locator(".library-item").filter({ hasText: "Bugfix" }).click();
    const stages = dlg.locator(".stage-list li");
    await stages.first().dragTo(stages.last());
    assert((await stages.first().innerText()).includes("Repair"));
    await pick("Move Repair down").click();
    await pick("Move Repair up").click();
    assert((await dlg.locator(".stage-list li").first().innerText()).includes("Repair"));
    await pick("Move Repair down").click();
    await pick("Add stage").click();
    await pick("Remove stage").click();
    await shot("editor");
    await pick("Save as template").click();
    await dlg.getByLabel("Save on this computer as").fill("Test repair");
    await pick("Save template").click();
    await dlg.getByText("Test repair", { exact: true }).click();
    await dlg.getByLabel("Require my approval after this stage").check();
    await pick("Use message draft").click();
    const claim = (id: string) => ({ chunks: [], toolUse: { name: "stage_done", id, input: { summary: "Ready." } } });
    fake.script(claim("first"), { chunks: ["Ready for review."] }, claim("second"), { chunks: ["Repaired."] });
    await pick("Run workflow").click();
    await page.locator(".run-bar[data-status=approval]").waitFor();
    await shot("approval");
    await page.locator(".workflow-gate button.approve").click();
    await page.locator(".run-bar[data-status=complete]").waitFor();
    await page.locator("#sidebar .studio-link").click();
    await pick("Set goal").click();
    await dlg.getByLabel("Goal", { exact: true }).fill("Check the project");
    await dlg.getByLabel("Success criteria").fill("Inspect the result");
    await pick("Delegate").click();
    await pick("Set goal").click();
    assert.equal(await dlg.getByLabel("Goal", { exact: true }).inputValue(), "Check the project");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("goal");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 720 });
      await shot("goal-" + width);
      assert(
        await dlg.evaluate(
          (e) =>
            e.scrollWidth <= e.clientWidth + 1 &&
            e.querySelector(".studio-body")!.scrollWidth <= e.querySelector(".studio-body")!.clientWidth + 1,
        ),
      );
    }
    await page.setViewportSize({ width: 1133, height: 756 });
    fake.script(
      { chunks: ["Started", " holding"], holdLast: true },
      { chunks: ["Inspected."] },
      { chunks: ['{"verdict":"met","evidence":["Inspected the file"]}'] },
    );
    await pick("Start goal").click();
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
    await pick("Delegate").click();
    await dlg.getByLabel("Brief", { exact: true }).fill("Inspect the files");
    await pick("Add worker").click();
    await dlg.getByLabel("Brief", { exact: true }).last().fill("Review the tests");
    await shot("delegate");
    fake.script({ chunks: ["Files reviewed"] }, { chunks: ["Tests reviewed"] });
    await pick("Start workers").click();
    await page.locator(".run-bar[data-status=complete]").getByText("Reports").click();
    await dlg
      .getByText(/Files reviewed/)
      .first()
      .waitFor();
    await pick("Review worker changes").click();
    await page.locator("#drawer .combined-summary").waitFor();
    await shot("reports");
    assert.equal(fake.requests.length, 9);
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
      "Desktop library, stage order, templates, narrow layouts, pause/resume, evidence, draft, two workers, review and Sol image passed.",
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
