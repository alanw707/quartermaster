/**
 * Seed a throwaway Quartermaster home with sessions and screenshot every view
 * of the page `qm serve` serves, in light and dark. Used for the UI polish
 * pass's before and after shots, so both come from the same data.
 *
 *   bun run .scratch/ui-polish/shoot.ts .scratch/ui-polish/before
 *
 * Uses the tests' sandbox and fake provider: no real provider, no real home.
 */
import { cpSync, mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { startFakeProvider } from "../../../test/fake-provider.ts";
import { sandbox, serve } from "../../../test/harness.ts";

const out = resolve(process.argv[2] ?? ".scratch/calm-exchange/critique/shots");
mkdirSync(out, { recursive: true });
const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"];

const fake = startFakeProvider();
const box = sandbox();
await box.run(["login", "anthropic"], KEY + "\n");
cpSync(join(import.meta.dir, "../../../test/fixtures/extensions/dialogs"), join(box.work, ".quartermaster", "extensions"), { recursive: true });
const env = { QM_ANTHROPIC_BASE_URL: fake.url };

async function past(args: string[], input: string): Promise<string> {
  const before = new Set(box.recordFiles());
  const r = await box.run(args, input, env);
  if (r.code !== 0) throw new Error(r.stderr);
  return basename(box.recordFiles().find((f) => !before.has(f))!, ".jsonl");
}

// A past session with markdown, a read, a write and an edit (a diff card).
await Bun.write(`${box.work}/notes.txt`, "first line\nsecond line\n");
fake.script(
  { chunks: ["Reading the notes first."], toolUse: { id: "toolu_r1", name: "read", input: { path: "notes.txt" } }, usage: { input: 4200, output: 60, cacheWrite: 3000 } },
  { chunks: [], toolUse: { id: "toolu_w1", name: "write", input: { path: "plan.md", content: "# Plan\n\n- rename\n- test\n" } }, usage: { input: 4400, output: 40, cacheRead: 3000 } },
  { chunks: [], toolUse: { id: "toolu_e1", name: "edit", input: { path: "notes.txt", oldText: "second line", newText: "second line, edited" } }, usage: { input: 4600, output: 40, cacheRead: 4300 } },
  {
    chunks: [
      "Done. Here is what changed:\n\n",
      "1. Wrote `plan.md` with the two steps.\n2. Edited the second line of `notes.txt`.\n\n",
      "```ts\nexport function rename(from: string, to: string): void {\n  // 42 call sites\n}\n```\n\n> The tests were not run.",
    ],
    usage: { input: 4800, output: 180, cacheRead: 4500 },
  },
);
const main = await past([...SONNET, "--permissions", "allow-edits"], "tidy the notes and write a plan\n");

// A Handoff chain of two sessions.
fake.script(
  { chunks: ["Found it."], usage: { input: 1000, output: 100 } },
  { chunks: ["## Goal\nRename it.\n\n## Next\nRun the tests."], usage: { input: 1000, output: 100 } },
  { chunks: ["Renamed."], usage: { input: 1000, output: 100 } },
);
await past([...SONNET, "--permissions", "allow-edits"], "find it\n/handoff\ns\n\n\n\n\nquit\n").catch(() => undefined);

const core = await serve(box, env);
const post = (path: string, body: unknown = {}) => core.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const browser = await chromium.launch({ channel: "msedge" });

async function shoot(scheme: "light" | "dark") {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const snap = async (name: string, p: Page = page) => {
    await p.waitForTimeout(250);
    await p.screenshot({ path: join(out, `${scheme}-${name}.png`) });
  };
  await page.goto(core.open);
  await page.locator("#sessions tbody tr").first().waitFor();
  await snap("01-sessions");

  // The past session, then the drawer's tabs.
  await page.locator(`#sidebar [data-session="${main}"]`).getByRole("link").click();
  await page.locator("#exchange").waitFor();
  await snap("02-past-session");
  await page.locator("#drawer-toggle").click();
  for (const [i, name] of ["Usage", "Inspector", "Handoff", "Proposals"].entries()) {
    await page.locator(".drawer-tabs").getByRole("tab", { name }).click();
    await snap(`0${3 + i}-drawer-${name.toLowerCase()}`);
  }
  await page.locator("#drawer-toggle").click();

  // New session, live session idle, permission prompt.
  await page.getByRole("link", { name: "New session" }).click();
  await snap("07-new-session");
  const r = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "ask" });
  const id = ((await r.json()) as any).id;
  const item = page.locator(`#sidebar [data-session="${id}"]`);
  await item.locator(".status", { hasText: "idle" }).waitFor();
  await item.getByRole("link").click();
  await page.getByLabel("Message").waitFor();
  await snap("08-live-idle");
  await page.getByLabel("Message").focus();
  await page.keyboard.press("Tab");
  await snap("08b-live-focus");

  fake.script(
    { chunks: ["I'll write the file."], toolUse: { id: `toolu_p${scheme}`, name: "write", input: { path: "a.txt", content: "a\nb\n" } } },
    { chunks: ["Written. Working on the rest", " now."], holdLast: true },
    { chunks: ["Steered."] },
    { chunks: ["Followed up."] },
  );
  await page.getByLabel("Message").fill("write a.txt");
  await page.getByLabel("Message").press("Enter");
  await item.locator(".status", { hasText: "waiting for permission" }).waitFor();
  await snap("09-permission-prompt");
  await page.getByRole("button", { name: "Allow", exact: true }).click();
  await page.locator("#live").getByText("Working on the rest").waitFor();
  await page.getByLabel("Message").fill("also check the README");
  await page.getByLabel("Message").press("Enter");
  await page.getByLabel("Message").fill("then run the tests and summarise what failed");
  await page.getByLabel("Message").press("Control+Enter");
  await page.locator("#queue .chip").nth(1).waitFor();
  await snap("10-queue-chips");
  fake.release();
  await item.locator(".status", { hasText: "idle" }).waitFor({ timeout: 15_000 });

  // A dialog and a toast.
  await page.getByLabel("Message").fill("/ask");
  await page.getByLabel("Message").press("Enter");
  await page.getByRole("dialog").waitFor();
  await snap("11-dialog-confirm");
  await page.getByRole("dialog").getByRole("button", { name: "Yes" }).click();
  await page.getByRole("dialog").getByText("Pick a colour").waitFor();
  await snap("12-dialog-select");
  await page.getByRole("dialog").getByRole("button", { name: "green" }).click();
  await page.getByRole("dialog").getByText("Your name").waitFor();
  await snap("13-dialog-input");
  await page.getByRole("dialog").getByRole("textbox").fill("Ada");
  await page.getByRole("dialog").getByRole("textbox").press("Enter");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await snap("14-live-after-dialogs");

  // Settings, Providers, Suggestions.
  await page.getByRole("link", { name: "Settings" }).click();
  await snap("15-settings");
  await page.getByRole("link", { name: "Providers" }).click();
  await snap("16-providers");
  await page.locator("#suggestions-link").click();
  await snap("17-suggestions");
  await page.close();
}

try {
  for (const scheme of ["light", "dark"] as const) await shoot(scheme);
  console.log(`shots in ${out}`);
} finally {
  fake.release();
  await browser.close();
  await core.stop();
  await fake.stop();
  box.cleanup();
}
