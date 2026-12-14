import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { confirmLabel, hunkRows, renamePreview, plannedWords, restoreLine, type PlannedFile } from "../ui/state/changes.ts";

/**
 * The drawer's Changes tab (milestone eight, ticket 06), driven in the
 * installed Edge through Playwright against the real `qm serve` with the fake
 * provider: a session edits the developer's file and writes a new one; the
 * tab lists them with their hunks, previews a restore, and writes only what
 * applies; a conflict is shown and its file left untouched.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";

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
  page = await browser.newPage();
});

afterEach(async () => {
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join("");

/** A session that edited line 3 of `a.txt` and wrote `new.txt` in turn 1, then ended; the Changes tab open on it. */
async function changesTab(before?: () => void, two = false, line = 3) {
  writeFileSync(join(box.work, "a.txt"), numbered(Math.max(20, line + 3)));
  fake.script(
    call("r1", "read", { path: "a.txt" }),
    call("e1", "edit", { path: "a.txt", oldText: `line ${line}\n`, newText: "line three\n" }),
    ...(two ? [call("e2", "edit", { path: "a.txt", oldText: "line 18\n", newText: "eighteen\n" })] : []),
    call("w1", "write", { path: "new.txt", content: "made by the session\n" }),
    { chunks: ["Done."] },
  );
  const records = new Set(box.recordFiles());
  const run = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"], "change the files\n", {
    QM_ANTHROPIC_BASE_URL: fake.url,
  });
  expect(run.code).toBe(0);
  const id = basename(box.recordFiles().find((f) => !records.has(f))!, ".jsonl");
  before?.();
  core = await serve(box);
  await page.goto(core.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.locator("#exchange").getByText("Done.").waitFor();
  await page.getByRole("button", { name: "Tools panel" }).click();
  const drawer = page.locator("#drawer");
  await drawer.locator("#analysis-view").selectOption("changes");
  return drawer;
}

test("a three-digit line number stays on one line in an ordinary restore preview", async () => {
  await page.setViewportSize({ width: 1040, height: 720 });
  const drawer = await changesTab(undefined, false, 101);
  await drawer.getByRole("button", { name: "Restore file a.txt" }).click();
  const preview = drawer.getByRole("region", { name: "Restore preview" });
  const cell = preview.locator("td.ln", {hasText: /^101$/}).first();
  await cell.waitFor();
  const lines = await cell.evaluate(el => {
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  });
  expect(lines).toBe(1);
});

test("the tab lists the turn's files with their hunks; Restore file previews the diff and writes the file", async () => {
  const drawer = await changesTab();
  // Not a git repository here: said so.
  await drawer.getByText("Shell changes are not tracked here (not a git repository).").waitFor();
  const turn = drawer.locator(".changes-turn[data-turn='1']");
  await turn.locator("h3", { hasText: "Turn 1" }).waitFor();
  const a = turn.locator(".changes-file[data-path='a.txt']");
  expect(await a.locator(".changes-file-head").textContent()).toContain("changed by edit");
  expect(await a.locator("tr.del .code").textContent()).toBe("line 3");
  expect(await a.locator("tr.add .code").textContent()).toBe("line three");
  const made = turn.locator(".changes-file[data-path='new.txt']");
  expect(await made.locator(".changes-file-head").textContent()).toContain("created by write");
  expect(await made.locator("tr.add .code").textContent()).toBe("made by the session");

  // Restore file: the preview first; nothing written yet.
  await a.getByRole("button", { name: "Restore file" }).click();
  const preview = drawer.getByRole("region", { name: "Restore preview" });
  await preview.locator("h3", { hasText: "Restore a.txt in turn 1" }).waitFor();
  expect(await preview.locator("h3").evaluate(el => el.matches(":focus"))).toBe(true);
  await page.keyboard.press("Escape");
  const origin = a.getByRole("button", { name: "Restore file a.txt" });
  await origin.waitFor({ timeout: 3000 });
  expect(await origin.evaluate(el => el.matches(":focus"))).toBe(true);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toContain("line three\n");
  await page.keyboard.press("Enter");
  await preview.waitFor();
  const planned = preview.locator(".changes-file[data-path='a.txt']");
  expect(await planned.getAttribute("data-result")).toBe("applied");
  expect(await planned.locator("tr.del .code").textContent()).toBe("line three");
  expect(await planned.locator("tr.add .code").textContent()).toBe("line 3");
  expect(await preview.locator(".changes-file").count()).toBe(1);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toContain("line three\n");

  await preview.getByRole("button", { name: "Restore 1 file" }).click();
  await drawer.getByText("Restored a.txt in turn 1: 1 file").waitFor();
  expect(await drawer.locator("#analysis-view").evaluate(el => el.matches(":focus"))).toBe(true);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe(numbered(20));
  expect(existsSync(join(box.work, "new.txt"))).toBe(true);
  // The list is back, refreshed.
  await drawer.locator(".changes-turn[data-turn='1']").waitFor();
}, 60_000);

test("a conflict is shown with what the change did and the file now, and the file is left as it is", async () => {
  const developers = numbered(20).replace("line 3\n", "line three, and the developer's\n");
  const drawer = await changesTab(() => writeFileSync(join(box.work, "a.txt"), developers));
  await drawer.getByRole("button", { name: "Restore turn" }).click();
  const preview = drawer.getByRole("region", { name: "Restore preview" });
  const conflict = preview.locator(".changes-file[data-path='a.txt']");
  await conflict.waitFor();
  expect(await conflict.getAttribute("data-result")).toBe("conflict");
  expect(await conflict.textContent()).toContain("Left as it is.");
  expect(await conflict.locator(".conflict-hunk tr.add .code").textContent()).toBe("line three");
  expect(await conflict.locator(".conflict-hunk pre.file-now").textContent()).toContain("line three, and the developer's");
  const deleted = preview.locator(".changes-file[data-path='new.txt']");
  expect(await deleted.textContent()).toContain("Will be deleted");

  // Cancel writes nothing.
  await preview.getByRole("button", { name: "Cancel" }).click();
  const turnButton = drawer.getByRole("button", { name: "Restore turn 1" });
  await turnButton.waitFor({ timeout: 3000 });
  expect(await turnButton.evaluate(el => el.matches(":focus"))).toBe(true);
  expect(existsSync(join(box.work, "new.txt"))).toBe(true);

  await drawer.getByRole("button", { name: "Restore turn" }).click();
  await drawer.getByRole("button", { name: "Restore 1 file" }).click();
  await drawer.getByText("Restored turn 1: 1 file, 1 left in conflict").waitFor();
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe(developers);
  expect(existsSync(join(box.work, "new.txt"))).toBe(false);
}, 60_000);

test("a failed preview leaves the list available, and repeated clicks request one plan and one restore", async () => {
  const drawer = await changesTab();
  let plans = 0;
  let restores = 0;
  await page.route("**/restore/plan", route => {
    plans++;
    return plans === 1 ? route.fulfill({ status: 503, json: { error: "Preview unavailable" } }) : route.continue();
  });
  await page.route("**/restore", route => {
    restores++;
    return route.continue();
  });
  const action = drawer.getByRole("button", { name: "Restore turn 1" });
  await action.click();
  await drawer.getByRole("alert").filter({ hasText: "Preview unavailable" }).waitFor();
  expect(await action.isEnabled()).toBe(true);
  expect(existsSync(join(box.work, "new.txt"))).toBe(true);
  await action.evaluate(button => { button.click(); button.click(); });
  const confirm = drawer.getByRole("button", { name: "Restore 2 files" });
  await confirm.waitFor();
  expect(await drawer.getByRole("alert").count()).toBe(0);
  await confirm.evaluate(button => { button.click(); button.click(); });
  await drawer.getByText("Restored turn 1: 2 files").waitFor();
  expect(plans).toBe(2);
  expect(restores).toBe(1);
  expect(existsSync(join(box.work, "new.txt"))).toBe(false);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe(numbered(20));
}, 60_000);

test("a session that changed no files says so", async () => {
  fake.script({ chunks: ["Hello."] });
  const records = new Set(box.recordFiles());
  expect((await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"], "hi\n", { QM_ANTHROPIC_BASE_URL: fake.url })).code).toBe(0);
  const id = basename(box.recordFiles().find((f) => !records.has(f))!, ".jsonl");
  core = await serve(box);
  await page.goto(core.open);
  await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
  await page.getByRole("button", { name: "Tools panel" }).click();
  await page.locator("#drawer").locator("#analysis-view").selectOption("changes");
  await page.locator("#drawer").getByText("No file changes in this session yet.").waitFor();
}, 60_000);

test("the tab's words", () => {
  expect(restoreLine({ turn: 2, applied: 3, conflict: 1, skipped: 0, changed: 0 })).toBe("Restored turn 2: 3 files, 1 left in conflict");
  expect(restoreLine({ turn: 1, file: "a.txt", applied: 1, conflict: 0, skipped: 0, changed: 0 })).toBe("Restored a.txt in turn 1: 1 file");
  expect(restoreLine({ file: "b.txt", applied: 0, conflict: 0, skipped: 1, changed: 0 })).toBe("Restored b.txt: 0 files, 1 skipped");
  const applied: PlannedFile = { path: "a", result: "applied", toolCallIds: [], current: null, content: "x", diff: "", now: null };
  const skipped: PlannedFile = { path: "b", result: "skipped", toolCallIds: [], current: null, reason: "why" };
  expect(plannedWords(skipped)).toBe("Skipped. Why.");
  expect(plannedWords({ ...skipped, reason: "Review manually." })).toBe("Skipped. Review manually.");
  expect(confirmLabel([applied, skipped])).toBe("Restore 1 file");
  expect(confirmLabel([applied, applied])).toBe("Restore 2 files");
  expect(hunkRows("@@ -1,2 +1,2 @@\n a\n-b\n+c")).toEqual([
    { kind: "head", text: "@@ -1,2 +1,2 @@" },
    { kind: "same", text: "a" },
    { kind: "del", text: "b" },
    { kind: "add", text: "c" },
  ]);
});

test("the developer can review and restore a matching hunk while leaving a conflict untouched", async () => {
  const path = join(box.work, "a.txt");
  const mixed = numbered(20).replace("line 3\n", "developer edit\n").replace("line 18\n", "eighteen\n");
  const drawer = await changesTab(() => writeFileSync(path, mixed), true);
  await drawer.locator('[data-path="a.txt"]').getByRole("button", { name: "Restore file" }).click();
  const preview = drawer.getByRole("region", { name: "Restore preview" });
  const choice = preview.getByRole("checkbox", { name: "Restore matching changes only" });
  await choice.waitFor();
  expect(await choice.isChecked()).toBe(false);
  expect(await preview.locator(".restore-matching .add .code").textContent()).toBe("line 18");
  expect(await preview.locator(".conflict-hunk pre.file-now").textContent()).toContain("developer edit");
  await choice.press("Space");
  const confirm = preview.getByRole("button", { name: "Restore 1 file" });
  await confirm.waitFor();
  expect(readFileSync(path, "utf8")).toBe(mixed);
  await confirm.click();
  await drawer.getByText(/1 partially restored with conflicts remaining/).waitFor();
  expect(readFileSync(path, "utf8")).toBe(numbered(20).replace("line 3\n", "developer edit\n"));
  expect(existsSync(join(box.work, "new.txt"))).toBe(true);
  expect(box.records()[0]!.find(event => event.type === "restored")?.files).toMatchObject([{ path: "a.txt", result: "applied", partial: true }]);
}, 60_000);

test("interrupted shell differences are visibly separate from restorable work", async () => {
  const drawer = await changesTab(() => {
    const events = box.records()[0]!;
    const sample = events.find(e => e.type === "file_changed" && e.path === "a.txt")!;
    const review = { type: "shell_review", time: new Date().toISOString(), seq: events.at(-1)!.seq + 1,
      turn: 2, toolCallId: "cut", note: "Review them manually.", files: [{ ...sample, by: "shell" }] };
    appendFileSync(box.recordFiles()[0]!, JSON.stringify(review) + "\n");
  });
  const review = drawer.getByRole("region", { name: "Interrupted shell" });
  await review.getByText("Review only").waitFor();
  expect(await review.locator("tr.del .code").textContent()).toBe("line 3");
  expect(await review.locator("tr.add .code").textContent()).toBe("line three");
  expect(await review.getByRole("button", { name: /Restore/ }).count()).toBe(0);
  expect(await drawer.getByRole("button", { name: "Restore turn" }).count()).toBe(1);
}, 60_000);

test("after reopening a shell session, Restore keeps earlier ignored files and reviews uncertain line endings", async () => {
  function git(...args: string[]) {
    const result = Bun.spawnSync(["git", "-C", box.work, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args]);
    expect(result.exitCode).toBe(0);
  }
  const write = (name: string, text: string) => writeFileSync(join(box.work, name), text);
  const read = (name: string) => readFileSync(join(box.work, name), "utf8");
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  write(".gitignore", "*.log\n");
  write(".gitattributes", "*.txt text eol=lf\n");
  write("notes.log", "developer notes\n");
  write("mixed.txt", "one\r\ntwo\nthree\r\n");
  write("uniform.txt", "one\r\ntwo\r\nthree");
  git("add", ".");
  git("commit", "-qm", "base");
  fake.script(call("s1", "shell", { command: "Set-Content -LiteralPath .gitignore -Value 'cache/'; Set-Content -LiteralPath mixed.txt,uniform.txt,new.txt -Value 'shell' -NoNewline" }), { chunks: ["Updated the files."] });
  const run = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"], "Update the files\n", { QM_ANTHROPIC_BASE_URL: fake.url });
  expect(run.code).toBe(0);
  const id = basename(box.recordFiles()[0]!, ".jsonl");
  const cli = await box.run(["changes", id]);
  core = await serve(box);
  await page.goto(core.open);
  await page.locator('#sidebar [data-session="' + id + '"]').getByRole("link").click();
  await page.locator("#exchange").getByText("Updated the files.").waitFor();
  await page.getByRole("button", { name: "Tools panel" }).click();
  const drawer = page.locator("#drawer");
  await drawer.locator("#analysis-view").selectOption("changes");
  await drawer.locator('[data-path="notes.log"]').waitFor();
  await page.setViewportSize({ width: 410, height: 1060 });
  if (process.env.QM_GUARD_SHOT) await drawer.screenshot({ path: process.env.QM_GUARD_SHOT });
  expect(cli.stdout).toContain("notes.log  (review only)");
  expect(cli.stdout).toContain("original file bytes");
  for (const name of ["notes.log", "mixed.txt"]) {
    const file = drawer.locator('[data-path="' + name + '"]');
    expect(await file.textContent()).toContain("Review only");
    expect(await file.getByRole("button").count()).toBe(0);
  }
  await drawer.getByRole("button", { name: "Restore turn 1" }).click();
  await drawer.getByRole("button", { name: "Restore 3 files" }).waitFor();
  expect(await drawer.locator('[data-result="skipped"]').count()).toBe(2);
  if (process.env.QM_GUARD_PLAN) await drawer.screenshot({ path: process.env.QM_GUARD_PLAN });
  await drawer.getByRole("button", { name: "Restore 3 files" }).click();
  await drawer.getByText(/3 files, 2 skipped/).waitFor();
  expect(read("notes.log")).toBe("developer notes\n");
  expect(read("mixed.txt")).toBe("shell");
  expect(read("uniform.txt")).toBe("one\r\ntwo\r\nthree");
  expect(read(".gitignore")).toBe("*.log\n");
  expect(existsSync(join(box.work, "new.txt"))).toBe(false);
}, 60_000);

test("a rename preview groups all files, including header-like code and a missing final newline", () => {
  const description = [
    "Permission needed to rename first to last: 3 changes in 2 files:",
    "  | --- one file.ts", "  | +++ one file.ts", "  | @@ -1,1 +1,1 @@",
    "  | --- first", "  | +++ last", "  | @@ -20,1 +20,1 @@",
    "  | -first", "  | +last", "  | \\ No newline at end of file",
    "  | --- two.ts", "  | +++ two.ts", "  | @@ -2,2 +2,2 @@", "  |  // keep this", "  | -first", "  | +last",
  ].join("\n");
  const files = renamePreview(description)!;
  expect(files.map(file => file.path)).toEqual(["one file.ts", "two.ts"]);
  expect(files[0]!.lines).toEqual([
    { kind: "del", old: 1, text: "-- first" }, { kind: "add", next: 1, text: "++ last" },
    { kind: "del", old: 20, text: "first" }, { kind: "add", next: 20, text: "last" },
    { kind: "note", text: "\\ No newline at end of file" },
  ]);
  expect(files[1]!.lines[0]).toEqual({ kind: "same", old: 2, next: 2, text: "// keep this" });
  for (const bad of [description.replace("2 files", "3 files"), description.replace("+++ two.ts", "+++ other.ts"),
    description.slice(0, description.lastIndexOf("\n")), description + "\nextra"]) expect(renamePreview(bad)).toBeUndefined();
});
