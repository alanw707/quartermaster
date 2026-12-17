import { expect, test } from "bun:test";
import { existsSync, linkSync, renameSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { sandbox, serve, type Served } from "./harness.ts";
import { emptyTrash } from "../src/serve/empty-trash.ts";
import { pinTrashEntry } from "../src/serve/trash-handle.ts";

test("Trash cannot be redirected during the final identity check", () => {
  const { box, output } = fixture();
  try {
    const path = join(output, "a".repeat(64) + ".txt");
    pinTrashEntry(output, true, false, () => {
      expect(() => renameSync(output, join(box.home, "swapped"))).toThrow();
      pinTrashEntry(path, false, true, () => {
        expect(() => renameSync(path, join(box.home, "moved"))).toThrow();
      });
    });
    expect(existsSync(path)).toBe(false);
  } finally { box.cleanup(); }
});

function fixture() {
  const box = sandbox();
  const trash = join(box.home, "trash", "sessions"), live = join(box.home, "sessions");
  mkdirSync(trash, { recursive: true });
  mkdirSync(live, { recursive: true });
  const record = (sessionId: string) => JSON.stringify({ type: "session_start", sessionId, seq: 0, time: new Date().toISOString(), cwd: box.work }) + "\n";
  for (const id of ["first", "second"]) writeFileSync(join(trash, id + ".jsonl"), record(id));
  writeFileSync(join(trash, "first.draft.txt"), "draft");
  const keep = join(live, "keep.jsonl");
  writeFileSync(keep, record("keep"));
  const output = join(trash, "first.outputs");
  mkdirSync(output);
  writeFileSync(join(output, "a".repeat(64) + ".txt"), "test");
  return { box, trash, live, keep, output };
}

for (const risk of ["draft", "unknown", "conflict", "junction", "hard link", "new record", "replacement directory"]) {
  test(`Empty Trash refuses ${risk} after review before removing anything`, () => {
    const { box, trash, live, keep, output } = fixture();
    try {
      const folder = join(trash, "second.outputs");
      if (risk === "replacement directory") mkdirSync(folder);
      const plan = emptyTrash(box.home).preview!;
      expect(plan).toMatchObject({ ids: ["first", "second"], drafts: 1, outputs: 1 });
      if (risk === "replacement directory") {
        renameSync(folder, join(box.home, "old"));
        mkdirSync(folder);
      }
      if (risk === "draft") writeFileSync(join(trash, "first.draft.txt"), "revised");
      if (risk === "unknown") writeFileSync(join(output, "unrelated.txt"), "protected");
      if (risk === "conflict") writeFileSync(join(live, "first.jsonl"), "live");
      if (risk === "junction") symlinkSync(live, join(trash, "second.outputs"), "junction");
      if (risk === "hard link") linkSync(keep, join(trash, "second.draft.txt"));
      if (risk === "new record") writeFileSync(join(trash, "third.jsonl"), JSON.stringify({ type: "session_start", sessionId: "third" }) + "\n");
      expect(emptyTrash(box.home, plan.revision).problem).toBeTruthy();
      for (const name of ["first.jsonl", "second.jsonl", "first.draft.txt"]) expect(existsSync(join(trash, name))).toBe(true);
      expect(readFileSync(keep, "utf8")).toContain("keep");
    } finally { box.cleanup(); }
  });
}

test("Empty Trash requires confirmation, includes filtered sessions and leaves live records alone", async () => {
  const { box, keep, trash } = fixture();
  const browser = await chromium.launch({ channel: "msedge" });
  let core: Served | undefined;
  try {
    core = await serve(box);
    const response = await core.api("/api/maintenance/empty-trash", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: emptyTrash(box.home).preview!.revision }) });
    expect(response.status).toBe(400);
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(core.open);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("App menu").click();
    await page.locator("#app-menu").getByRole("link", { name: "Storage & maintenance" }).click();
    await page.getByLabel("Find by session ID").fill("first");
    await button("Empty Trash…").click();
    await page.getByText(/permanently deletes 2 records/).waitFor();
    const confirm = button("Permanently delete all trashed sessions");
    expect(await confirm.isDisabled()).toBe(true);
    await page.getByLabel("Type EMPTY to confirm").fill("EMPTY");
    await page.locator("fieldset").filter({ has: confirm }).getByRole("button", { name: "Cancel" }).click();
    expect(existsSync(join(trash, "first.draft.txt"))).toBe(true);
    await button("Empty Trash…").click();
    expect(await confirm.isDisabled()).toBe(true);
    await page.getByLabel("Type EMPTY to confirm").fill("EMPTY");
    await confirm.click();
    await page.getByText(/Permanently deleted 2 trashed sessions/).waitFor();
    expect((await core.json("/api/maintenance")).trashRecords).toBe(0);
    expect(existsSync(join(trash, "first.outputs"))).toBe(false);
    expect(readFileSync(keep, "utf8")).toContain("keep");
  } finally { await browser.close(); await core?.stop(); box.cleanup(); }
}, 30000);

// The outputs folder also holds the browser tool's screenshots (`<sha>.png`) and, after an interrupted store,
// a `<sha>.txt.<pid>.part`: both are Quartermaster's own files, and refusing them blocked Empty Trash for good.
test("Empty Trash removes a session's screenshots and interrupted output writes", () => {
  const { box, trash, output } = fixture();
  try {
    writeFileSync(join(output, "b".repeat(64) + ".png"), "png");
    writeFileSync(join(output, "c".repeat(64) + ".txt.4242.part"), "half");
    const plan = emptyTrash(box.home).preview!;
    expect(plan).toMatchObject({ ids: ["first", "second"], outputs: 2 });
    expect(emptyTrash(box.home, plan.revision)).toEqual({ deleted: 2 });
    expect(existsSync(join(trash, "first.outputs"))).toBe(false);
    expect(existsSync(join(trash, "first.jsonl"))).toBe(false);
  } finally { box.cleanup(); }
});
