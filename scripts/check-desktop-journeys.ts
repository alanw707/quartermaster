/**
 * The journeys issue #121 is signed off by, in the packaged Windows app: find a session, steer during two
 * commands and a worker, recover from a lost connection, answer a blocked goal, inspect a failed check,
 * restore a draft after a restart, and the app's own zoom. The model is a stand-in; the window, the core
 * and the commands are real. Set QM_CLI to the packaged qm.exe, and QM_SHOTS to keep a picture of each.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type Script } from "../test/fake-provider.ts";
import { eventually, sandbox } from "../test/harness.ts";
import { desktopWindow } from "./bench-webview.ts";

const box = sandbox();
const fake = startFakeProvider();
const env = { QM_NO_BROWSER: "1", QM_SUGGESTIONS: "0", QM_ANTHROPIC_BASE_URL: fake.url };
const shell = (id: string, command: string): Script => ({ chunks: [], toolUse: { id, name: "shell", input: { command, timeout: 1 } } });
const until = (file: string) => `while (-not (Test-Path '${file}')) { Start-Sleep -Milliseconds 100 }`;

try {
  assert.equal((await box.run(["login", "anthropic"], "sk-ant-fake-key\n")).code, 0);
  // `desktopWindow` writes the user's settings, so the project's are what a check is named in.
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({
    checks: [{ name: "tests", command: "if (Test-Path bug.txt) { Write-Output '1 failed'; exit 1 } else { exit 0 }" }] }));

  let app = await desktopWindow(box, fake.url, false, env);
  let page = app.page;
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const message = () => page.locator("#composer textarea[name=text]");
  const live = (text: string) => page.locator("#live").getByText(text, { exact: true }).first();
  const enter = async (text: string) => { await message().fill(text); await message().press("Enter"); };
  const post = (path: string, body: unknown) => app.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const start = async () => {
    const made = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
    assert.equal(made.status, 201);
    return (await made.json() as { id: string }).id;
  };
  const open = async (id: string) => { await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click(); await message().waitFor(); };
  const done = async (name: string) => {
    assert(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), `${name}: the page scrolls sideways`);
    if (process.env.QM_SHOTS) await page.screenshot({ path: join(process.env.QM_SHOTS, name.replaceAll(" ", "-") + ".png") });
    console.log("ok  ", name);
  };

  // The live stream can be cut from the page, as a lost connection would.
  await page.evaluate(`{
    const fetch = window.fetch;
    window.fetch = async function (input, init) {
      if (input === "/api/live/events") {
        const drop = new AbortController();
        window.dropLiveStream = () => drop.abort();
        if (window.pauseReconnect) await window.pauseReconnect;
        init = { ...init, signal: AbortSignal.any([drop.signal, init.signal]) };
      }
      return fetch.call(window, input, init);
    };
  }`);

  try {
    // Find a session by what was said in it.
    for (const text of ["Fix the login redirect", "Explain the nightly build"]) {
      fake.script({ chunks: [`Done: ${text}.`] });
      await open(await start());
      await enter(text);
      await live(`Done: ${text}.`).waitFor();
    }
    await page.keyboard.press("Control+k");
    await page.keyboard.type("login");
    await page.keyboard.press("Enter");
    await live("Done: Fix the login redirect.").waitFor();
    await done("find a session");

    // Two commands and a worker run while the reply is steered; each ends in its own time.
    const busy = await start();
    await open(busy);
    fake.script(shell("one", until("one.txt")), shell("two", until("two.txt")), { chunks: ["Both are running."] },
      { chunks: [], toolUse: { id: "worker", name: "delegate", input: { jobs: [{ brief: "Review the index" }] } } },
      { chunks: ["Reviewing ", "done."], holdLast: true }, { chunks: ["Looking in lib instead."] });
    await enter("Run both checks");
    await live("Both are running.").waitFor();
    await enter("Have the index reviewed");
    const tasks = page.locator(".activity-task");
    await eventually("two commands and a worker listed", async () => /3 active/.test(await page.locator(".activity-card").innerText()));
    const top = (await message().boundingBox())!.y;
    await message().fill("Look in lib instead");
    await message().press("Control+Enter");
    await live("Looking in lib instead.").waitFor();
    assert.match(await page.locator(".activity-card").innerText(), /3 active/);
    assert(Math.abs((await message().boundingBox())!.y - top) < 2, "steering moved the message box");
    await done("steer during two commands and a worker");

    // The connection drops with work running: it says so, and nothing is lost when it returns.
    await message().fill("Kept while offline");
    await page.evaluate("window.pauseReconnect = new Promise(resolve => window.resumeStream = resolve); window.dropLiveStream()");
    const lost = page.getByText(/Reconnecting… Activity/).first();
    await lost.waitFor();
    await page.evaluate("window.resumeStream()");
    await lost.waitFor({ state: "hidden" });
    assert.equal(await message().inputValue(), "Kept while offline");
    assert.match(await page.locator(".activity-card").innerText(), /3 active/);
    await message().fill("");
    fake.release();
    writeFileSync(join(box.work, "one.txt"), "");
    writeFileSync(join(box.work, "two.txt"), "");
    await tasks.first().waitFor({ state: "detached", timeout: 30_000 });
    await done("recover from a lost connection");

    // A blocked goal says what it needs, and the answer resumes it.
    await open(await start());
    fake.script({ chunks: ["BLOCKED: Which phases?"] }, { chunks: ["Implemented."] }, { chunks: [JSON.stringify({ verdict: "met", evidence: ["All phases checked."] })] });
    await enter("goal: implement next phase");
    await page.locator('.run-bar[data-status="blocked"]').waitFor();
    await enter("All three phases");
    await page.locator('.run-bar[data-status="complete"]').waitFor();
    await done("answer a blocked goal");

    // A check that fails leads to the change behind it.
    await open(await start());
    const verdict = page.locator(".foot-line .verification-line");
    await verdict.click();
    await page.locator("#drawer").getByRole("button", { name: "Run checks" }).click();
    await verdict.filter({ hasText: /^Verified$/ }).waitFor();
    fake.script({ chunks: [], toolUse: { id: "bug", name: "write", input: { path: "bug.txt", content: "bug" } } }, { chunks: ["Wrote it."] });
    await enter("Write the bug");
    await verdict.filter({ hasText: "tests failed (new)" }).waitFor();
    await verdict.click();
    await page.locator("#drawer").getByRole("button", { name: "Diff of turn 1" }).click();
    await page.locator('#drawer .changes-turn[data-turn="1"] .changes-file[data-path="bug.txt"]').waitFor();
    await done("inspect a failed check");
    await page.locator("#drawer-toggle").click();

    // The app's own zoom: its keys size the window itself, and the size is kept.
    const width = () => page.evaluate("innerWidth") as Promise<number>;
    const before = await width();
    for (let i = 0; i < 5; i++) await page.keyboard.press("Control+=");
    await eventually("the window at 200%", async () => Math.abs((await width()) - before / 2) < 3);
    await message().waitFor();
    assert((await page.locator("#live").boundingBox())!.height >= 100, "no room for the conversation at 200%");
    await done("zoom to 200%");

    // A draft saved before the app closes is there when it opens again, at the size last picked.
    await page.locator("#composer").getByRole("button", { name: "Drafts" }).click();
    await message().fill("Finish the release notes");
    await page.getByRole("button", { name: "Save draft locally" }).click();
    await page.locator(".saved-draft pre").waitFor();
    const session = await page.locator("#tabs .current").getAttribute("data-session");
    const kept = JSON.parse(readFileSync(join(box.home, "config.json"), "utf8"));
    assert.equal(kept.desktop.zoom, 2);
    await app.stop();
    // `desktopWindow` writes the test's own settings, so the kept ones go in through the project's reader: the file itself.
    app = await desktopWindow(box, fake.url, false, env, false, kept);
    page = app.page;
    page.setDefaultTimeout(20_000);
    page.on("pageerror", (error) => errors.push(error.message));
    await eventually("the size kept", async () => Math.abs((await width()) - before / 2) < 3);
    await page.keyboard.press("Control+0");
    await eventually("Windows' own size", async () => Math.abs((await width()) - before) < 3);
    await page.locator(`#sidebar [data-session="${session}"]`).getByRole("link").click();
    await page.getByRole("button", { name: /^(Continue|Resume)/ }).first().click({ timeout: 5000 }).catch(() => {});
    await message().waitFor();
    await page.locator("#composer").getByRole("button", { name: "Drafts" }).click();
    await page.getByRole("button", { name: "Restore into empty message" }).click();
    assert.equal(await message().inputValue(), "Finish the release notes");
    await done("restore a draft after a restart");
    assert.deepEqual(errors, []);
  } catch (error) {
    if (process.env.QM_SHOTS) await page.screenshot({ path: join(process.env.QM_SHOTS, "failed.png") }).catch(() => {});
    throw error;
  } finally {
    await app.stop();
  }
} finally {
  await fake.stop();
  box.cleanup();
}
