/**
 * On Windows, set QM_CLI to the extracted qm.exe beside quartermaster.exe.
 * Run bun scripts/check-desktop-providers.ts. All services and credentials
 * are local fixtures. The app itself runs twice, sharing an isolated home.
 */
import { openSettingsPage } from "../test/settings-navigation.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import type { Script } from "../test/fake-provider.ts";
import { sandbox } from "../test/harness.ts";
import { desktopFixtures } from "./desktop-fixtures.ts";

const box = sandbox();
const { providers, launch, signIn, secrets, stop } = desktopFixtures(box);
const link = (page: Page, name: string) => page.locator("#sidebar").getByRole("link", { name, exact: true });
const button = (container: Page | Locator, name: string) => container.getByRole("button", { name, exact: true });
const panel = (page: Page, provider: string) => page.locator('#providers [data-provider="' + provider + '"]');
const call = (id: string, name: string, input: unknown): Script => ({ chunks: [], toolUse: { id, name, input } });

function project(provider: string) {
  const folder = join(box.work, provider);
  mkdirSync(folder);
  const write = (name: string, text: string) => writeFileSync(join(folder, name), text);
  const read = (name: string) => readFileSync(join(folder, name), "utf8");
  const git = (...args: string[]) => {
    const command = ["git", "-C", folder, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];
    const run = Bun.spawnSync([...command, ...args]);
    assert.equal(run.exitCode, 0, run.stderr.toString());
    return run.stdout.toString().trim();
  };
  write("a.txt", "one\ntwo\n");
  write("b.txt", "three\n");
  git("init", "-qb", "main");
  git("config", "core.autocrlf", "true");
  git("add", ".");
  git("commit", "-qm", "first");
  return { write, read, git, folder };
}

async function exercise(page: Page, [provider, model, server]: typeof providers[number]) {
  const { write, read, git, folder } = project(provider);
  await link(page, "New session").click();
  const field = (name: string) => page.getByLabel(name, { exact: true });
  await field("Project folder").fill(folder);
  await field("Provider").selectOption(provider);
  await field("Model").selectOption(model);
  await field("Permissions").selectOption("ask");
  await button(page, "Start").click();
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.waitFor();
  assert((await page.locator(".session-head .facts").getAttribute("title"))?.includes(folder));

  write("developer.txt", "independent\n");
  git("add", "developer.txt");
  git("commit", "-qm", "separate developer edit");
  const head = git("rev-parse", "HEAD");
  const end = "Local " + provider + " completed.";
  server.script(
    call("call_1", "shell", { command: "Set-Content -LiteralPath denied.txt -Value denied" }),
    call("call_2", "read", { path: "a.txt" }),
    call("call_3", "edit", { path: "a.txt", oldText: "one", newText: "ONE" }),
    call("call_4", "shell", { command: "Add-Content -LiteralPath b.txt -Value four" }),
    { chunks: [end] },
  );
  await input.fill("Check the " + provider + " project");
  await input.press("Enter");
  const prompt = (tool: string, hasText: string) => page.locator('#live .prompt[data-tool="' + tool + '"]').filter({ hasText });
  await button(prompt("shell", "denied.txt"), "Deny").click();
  await button(prompt("edit", "a.txt"), "Allow").click();
  await button(prompt("shell", "b.txt"), "Allow").click();
  await page.locator("#live").getByText(end, { exact: true }).waitFor();
  assert(!existsSync(join(folder, "denied.txt")));
  assert.equal(read("a.txt"), "ONE\ntwo\n");
  assert(read("b.txt").includes("four"));
  assert.equal(server.requests.length, 5);
  assert(Buffer.from(server.requests[0]!.bytes).toString().includes("separate developer edit"));
  const events = box.records().find(ev => ev.some(e => e.type === "head_moved" && e.to === head));
  assert(events);
  assert.equal(events.filter(e => e.type === "file_changed").length, 2);
  const id = events.find(e => e.type === "session_start")?.sessionId;
  assert.equal(typeof id, "string");
  console.log(provider, "5 requests, commit notice, denial and approved changes passed");

  return async (reopened: Page) => {
    await reopened.locator('#sidebar [data-session="' + id + '"]').getByRole("link").click();
    await reopened.getByText(end, { exact: true }).first().waitFor();
    const drawer = reopened.locator("#drawer");
    if (!await drawer.isVisible()) await button(reopened, "Tools panel").click();
    await drawer.locator("#analysis-view").selectOption("changes");
    await button(drawer, "Restore turn 1").click();
    await button(drawer, "Restore 2 files").click();
    await drawer.getByText(/Restored turn 1: 2 files/).waitFor();
    assert.equal(read("a.txt"), "one\ntwo\n");
    assert.equal(read("b.txt"), "three\n");
    assert.equal(read("developer.txt"), "independent\n");
    assert.equal(git("rev-parse", "HEAD"), head);
    console.log(provider, "restart and exact restore passed");
  };
}

try {
  const restores = [];
  const first = await launch();
  try {
    const page = first.page;
    const origin = new URL(page.url()).origin;
    const replies: Promise<string>[] = [];
    page.on("response", response => {
      if (response.url().startsWith(origin + "/api/") && response.headers()["content-type"]?.startsWith("application/json")) {
        replies.push(response.text().catch(() => ""));
      }
    });
    await openSettingsPage(page, "Providers");
    for (const [provider] of providers) await signIn(page, provider);
    for (const entry of providers) restores.push(await exercise(page, entry));
    const texts = [...await Promise.all(replies), await page.content(), JSON.stringify(box.records())].join("\n");
    for (const secret of secrets()) {
      assert(!texts.includes(secret), "Credential appeared in the UI, a JSON response or a session");
    }
  } finally {
    await first.stop();
  }
  const second = await launch();
  try {
    for (const restore of restores) await restore(second.page);
    await openSettingsPage(second.page, "Providers");
    for (const [provider] of providers) {
      const card = panel(second.page, provider);
      await button(card, "Log out").click();
      await button(card, "Yes").click();
      await card.locator(".login-state", { hasText: /^Not logged in/ }).waitFor();
    }
  } finally {
    await second.stop();
  }
} finally {
  await stop();
  box.cleanup();
}
console.log("Three local sign-ins, permission checks, restarts, restores, sign-outs and offline record rebuilds passed.");
