import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The Combined view in the app (milestone ten, ticket 06), in the installed Edge through Playwright against
 * the real `qm serve`: the delegate card's one list of workers links to the drawer's Workers tab, which shows
 * each worker's diff, verdict and cost with the conflict between them marked; Accept previews, applies, and
 * the chief's checks run after; a conflicting file stops and is left as it is; Discard asks, then removes
 * the worktree and its branch.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const BASE = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n";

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
  fake.release();
  await page.close();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

function git(...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", box.work, ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const post = (path: string, body: unknown = {}) => core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("the Combined view shows both workers' diffs, verdicts and costs with their conflict marked; Accept patches and runs the chief's checks; a conflicting file is left; Discard removes the worktree on a yes", async () => {
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(box.work, "app.txt"), BASE);
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ checks: [{ name: "typecheck", command: "Write-Output 'no errors'; exit 0" }] }));
  git("add", ".");
  git("commit", "-q", "-m", "start");
  fake.script(
    { chunks: [], toolUse: { id: "call_cv", name: "delegate", input: { jobs: [{ brief: "CV-ONE: edit one.", access: "write" }, { brief: "CV-TWO: edit one too.", access: "write" }] } } },
    { chunks: [], toolUse: { id: "v1a", name: "read", input: { path: "app.txt" } }, match: "CV-ONE" },
    { chunks: [], toolUse: { id: "v2a", name: "read", input: { path: "app.txt" } }, match: "CV-TWO" },
    { chunks: [], toolUse: { id: "v1b", name: "edit", input: { path: "app.txt", oldText: "one", newText: "ONE" } }, match: "CV-ONE" },
    { chunks: [], toolUse: { id: "v2b", name: "edit", input: { path: "app.txt", oldText: "one", newText: "uno" } }, match: "CV-TWO" },
    { chunks: [], toolUse: { id: "v1c", name: "write", input: { path: "a.txt", content: "from one\n" } }, match: "CV-ONE" },
    { chunks: [], toolUse: { id: "v2c", name: "write", input: { path: "b.txt", content: "from two\n" } }, match: "CV-TWO" },
    { chunks: ["Done one."], match: "CV-ONE" },
    { chunks: ["Done two."], match: "CV-TWO" },
    { chunks: ["Both reported."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0", QM_NO_BROWSER: "1" });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(core.open);
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" });
  expect(started.status).toBe(201);
  const id = ((await started.json()) as any).id as string;
  await page.locator(`#sidebar [data-session="${id}"] .status`, { hasText: "idle" }).waitFor();
  await page.locator(`#sidebar [data-session="${id}"] a`).first().click();
  await page.locator("#composer textarea").waitFor();
  expect((await post(`/api/sessions/${id}/messages`, { text: "split it" })).status).toBe(202);
  await page.locator("#live").getByText("Both reported.").waitFor();

  // The delegate card's one list: each job once, with every link, the duplicate gone.
  const card = page.locator('.tool.card[data-tool="delegate"]');
  await card.locator(".delegate-workers li").nth(1).waitFor({ state: "attached" });
  expect(await page.locator(".delegate-workers li").count()).toBe(2);
  expect(await page.locator(".worker-links").count()).toBe(0);
  await page.locator("details.worked > summary").first().click();
  const first = card.locator(".delegate-workers li").first();
  await card.locator(":scope > details > summary").click();
  await card.locator(".worker-combined").waitFor();
  expect(await first.locator(".worker-job").textContent()).toBe("Job 1");
  expect(await first.locator(".worker-open").count()).toBe(1);
  expect(await first.locator(".worker-inspector").count()).toBe(1);

  // Combined view: the drawer's Workers tab on this call.
  await card.locator(".worker-combined").click();
  const drawer = page.locator("#drawer");
  await drawer.locator("#analysis-view:has(option[value=workers]:checked)").waitFor();
  const jobs = drawer.locator(".combined-worker");
  await jobs.nth(1).waitFor();
  expect(await jobs.locator("h3").allTextContents()).toEqual(["CV-ONE: edit one.", "CV-TWO: edit one too."]);
  expect(await drawer.getByLabel("Worker groups").locator("option:checked").textContent()).toContain("CV-ONE: edit one. · 2/2 reported");
  expect(await jobs.first().locator(".state").textContent()).toBe("Report ready");
  await jobs.first().getByText("Assignment brief", { exact: true }).click();
  await jobs.first().locator(".worker-detail-text", { hasText: "CV-ONE: edit one." }).waitFor();
  await jobs.first().getByText("Read report").click();
  await jobs.first().getByText("Done one.").waitFor();
  expect(await drawer.locator(".combined-summary").textContent()).toBe("2 of 2 workers reported · 3 files · 1 in conflict");
  for (const width of [410, 768, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    await jobs.first().waitFor();
    expect(await drawer.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    if (process.env.QM_REVIEW_SHOT) await drawer.screenshot({ path: join(process.env.QM_REVIEW_SHOT, "review-" + width + ".png") });
  }
  // The conflict: app.txt, both changed line 1; marked on both workers' files.
  await drawer.locator(".combined-conflicts li", { hasText: "app.txt" }).waitFor();
  expect(await drawer.locator(".combined-conflicts li").textContent()).toContain("Worker 1 and Worker 2 both changed the same lines");
  expect(await drawer.locator('.combined-file.conflict[data-path="app.txt"]').count()).toBe(2);
  expect(await drawer.locator('.combined-file.conflict[data-path="a.txt"]').count()).toBe(0);
  // Each worker's diff, verdict and cost.
  const one = jobs.nth(0);
  expect(await one.locator('.combined-file[data-path="app.txt"] .counts').textContent()).toBe("+1 -1");
  expect(await one.locator(".combined-verdict").textContent()).toBe("Its checks: Verified");
  expect((await one.locator(".cost").textContent())!.length).toBeGreaterThan(0);

  // Accept job 1: previewed, nothing written yet; confirmed, both files are in, the chief's checks run and verify.
  expect(await one.locator(".combined-where").isVisible()).toBe(false);
  expect(await one.locator(".combined-file .diff").first().isVisible()).toBe(false);
  await one.locator(".combined-file summary").first().click();
  expect(await one.locator(".combined-file .diff").first().isVisible()).toBe(true);
  const firstFile = join((await one.locator(".combined-where code").textContent())!, "a.txt");
  await one.getByRole("button", { name: "Review changes" }).click();
  const preview = drawer.locator(".accept-preview");
  await preview.waitFor();
  await preview.locator("h3:focus").waitFor();
  // An external edit after preview must remain in the worker and get a fresh review.
  writeFileSync(firstFile, "updated by hand\n");
  await preview.getByRole("button", { name: "Accept 2 files" }).click();
  await drawer.getByRole("alert").filter({ hasText: "files changed" }).waitFor();
  await one.locator(".combined-file", { hasText: "updated by hand" }).waitFor();
  expect(await drawer.locator('[role="alert"]:focus').count()).toBe(1);
  expect(existsSync(join(box.work, "a.txt"))).toBe(false);
  await one.getByRole("button", { name: "Review changes" }).click();
  await preview.getByText("updated by hand", { exact: true }).first().waitFor();
  const planned = preview.locator(".changes-file");
  expect(await Promise.all([0, 1].map(async (n) => `${await planned.nth(n).getAttribute("data-path")} ${await planned.nth(n).getAttribute("data-result")}`))).toEqual([
    "a.txt applied",
    "app.txt applied",
  ]);
  expect(existsSync(join(box.work, "a.txt"))).toBe(false);
  await preview.getByRole("button", { name: "Accept 2 files" }).click();
  await drawer.locator(".combined-told", { hasText: "Worker 1: Accepted: 2 files applied." }).waitFor();
  expect(readFileSync(join(box.work, "app.txt"), "utf8")).toBe(BASE.replace("one", "ONE"));
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe("updated by hand\n");
  await drawer.locator(".combined-chief-verdict", { hasText: "The chief's files: Verified" }).waitFor();
  await jobs.nth(0).locator(".combined-accepted", { hasText: "Accepted: 2 files applied" }).waitFor();

  // End the chief before the second accept. Its recorded verdict must
  // become stale and the drawer should offer to resume checks.
  expect((await post(`/api/sessions/${id}/end`)).ok).toBe(true);
  await drawer.getByRole("button", { name: "Continue and verify" }).waitFor();
  // Accept job 2: app.txt stops as a conflict and is left; b.txt is applied.
  await jobs.nth(1).getByRole("button", { name: "Review changes" }).click();
  await preview.locator('.changes-file[data-path="app.txt"][data-result="conflict"]').waitFor();
  expect(await preview.locator('.changes-file[data-path="app.txt"] .conflict-hunk .diff').textContent()).toContain("uno");
  await preview.getByRole("button", { name: "Accept 1 file" }).click();
  await drawer.locator(".combined-told", { hasText: "Worker 2: Accepted: 1 file applied, 1 left in conflict." }).waitFor();
  expect(readFileSync(join(box.work, "app.txt"), "utf8")).toBe(BASE.replace("one", "ONE"));
  expect(readFileSync(join(box.work, "b.txt"), "utf8")).toBe("from two\n");

  await drawer.getByRole("button", { name: "Continue and verify" }).click();
  await drawer.locator(".combined-chief-verdict.verified").waitFor();
  const after = box.records().find(events => events[0]!.sessionId === id)!;
  expect(after.findLastIndex(e => e.type === "check_run")).toBeGreaterThan(after.findLastIndex(e => e.type === "worker_accepted"));
  // Discard worker 2: asked first; No keeps it, Yes removes its worktree and branch.
  const two = jobs.nth(1);
  const worktree = (await two.locator(".combined-where code").textContent())!;
  const branch = (await two.locator(".combined-where").textContent())!.match(/Branch (\S+) in/)![1]!;
  await two.getByRole("button", { name: "Discard" }).click();
  await two.locator(".discard-confirm button:focus").waitFor();
  expect(await two.locator(":focus").textContent()).toBe("No");
  await page.keyboard.press("Escape");
  await two.locator(".discard-worker:focus").waitFor();
  await two.getByRole("button", { name: "Discard" }).click();
  await two.getByRole("button", { name: "No" }).click();
  expect(existsSync(worktree)).toBe(true);
  await two.getByRole("button", { name: "Discard" }).click();
  await two.getByRole("button", { name: "Yes, discard" }).click();
  await drawer.locator(".combined-told", { hasText: "Discarded worker 2" }).waitFor();
  expect(existsSync(worktree)).toBe(false);
  expect(git("branch", "--list", branch)).toBe("");
  await jobs.nth(1).locator(".combined-note", { hasText: "Discarded" }).waitFor();
  expect(await drawer.locator(".combined-summary").textContent()).toBe("2 of 2 workers reported · 2 files");

  // The chief's record: the accepts and the discard, the applied files as file_changed by "worker", checks after.
  const chief = box.records().find((events) => events[0]!.sessionId === id)!;
  expect(chief.filter((e) => ["worker_accepted", "worker_discarded"].includes(e.type)).map((e) => [e.type, e.job])).toEqual([
    ["worker_accepted", 1],
    ["worker_accepted", 2],
    ["worker_discarded", 2],
  ]);
  expect(chief.filter((e) => e.type === "file_changed" && e.by === "worker").map((e) => e.path)).toEqual(["a.txt", "app.txt", "b.txt"]);
  expect(chief.findIndex((e) => e.type === "check_run" && !e.baseline)).toBeGreaterThan(chief.findIndex((e) => e.type === "worker_accepted"));
  // Only the first accepted worker is in this plan. A later user edit survives confirmation.
  const workerId = chief.find(e => e.type === "worker_accepted" && e.job === 1)!.workerId;
  const undo = await post(`/api/sessions/${id}/restore/plan`, { workerId });
  expect(undo.status).toBe(200);
  const undoPlan = await undo.json() as { planToken: string; files: { path: string }[] };
  expect(undoPlan.files.map(f => f.path).sort()).toEqual(["a.txt", "app.txt"]);
  writeFileSync(join(box.work, "a.txt"), "new user edit\n");
  const restored = await post(`/api/sessions/${id}/restore`, { planToken: undoPlan.planToken });
  expect(restored.status).toBe(200);
  expect(readFileSync(join(box.work, "a.txt"), "utf8")).toBe("new user edit\n");
  expect(readFileSync(join(box.work, "app.txt"), "utf8")).toBe(BASE);
  expect(existsSync(join(box.work, "b.txt"))).toBe(true);
}, 90_000);

test("reload while a worker runs retains its sibling report and the selected group through completion", async () => {
  fake.script(
    { chunks: [], toolUse: { id: "progress", name: "delegate", input: { jobs: [{ brief: "Standards review" }, { brief: "Spec review" }] } } },
    { chunks: ["Standards checked."], match: "Standards review" },
    { chunks: ["Checking ", "scope."], match: "Spec review", holdLast: true },
    { chunks: ["Both reviews done."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const id = (await (await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo" })).json() as { id: string }).id;
  await page.locator(`#sidebar [data-session="${id}"] a`).first().click();
  await post(`/api/sessions/${id}/messages`, { text: "review" });
  const activity = page.locator(".team-strip");
  await activity.filter({ hasText: /1 active.*Spec review/ }).waitFor({ timeout: 7000 });
  await page.goto(core.open);
  await page.locator(`#sidebar [data-session="${id}"] a`).first().click();
  await activity.click();
  const picker = page.locator(".worker-group-picker select");
  await picker.waitFor();
  expect(await picker.textContent()).toContain("1/2 reported");
  await page.getByText("Read report", { exact: true }).click({ timeout: 3500 });
  await page.locator(".worker-detail-text", { hasText: "Standards checked." }).waitFor();
  expect(await page.locator(".combined").getByRole("button", { name: "Accept" }).count()).toBe(0);
  fake.release();
  await page.locator(".combined-summary", { hasText: "2 of 2 workers reported" }).waitFor({ timeout: 6000 });
  expect(await picker.inputValue()).toBe("progress");
}, 30000);

test("Command center shortcuts preserve the review gates and return from every step to the job", async () => {
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({
    checks: [{ name: "note-policy", command: "bun check-note.js" }],
  }));
  writeFileSync(join(box.work, "check-note.js"), "if (require('fs').existsSync('note.txt')) process.exit(1);\n");
  git("add", ".");
  git("commit", "-qm", "base");
  fake.script(
    { chunks: [], toolUse: { id: "one", name: "delegate", input: { jobs: [
      { agent: "editor", title: "Write a note", brief: "Write the note", steps: ["Write the note"], access: "write" },
    ] } } },
    { chunks: [], toolUse: { id: "write", name: "write", input: { path: "note.txt", content: "note\n", step: 1 } } },
    { chunks: ["Draft ready.\n## Not checked\nManual review"], holdLast: true }, { chunks: ["Check the note."] },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
  await page.goto(core.open);
  const started = await post("/api/sessions", { provider: "anthropic", model: "claude-sonnet-4-5", cwd: box.work, permissionLevel: "yolo", mode: "lead" });
  const { id } = await started.json() as { id: string };
  await post("/api/sessions/" + id + "/messages", { text: "Prepare a change" });
  await page.getByRole("button", { name: "App menu" }).click();
  await page.getByRole("link", { name: "Command center" }).click();
  await page.getByRole("button", { name: "Continue conversation" }).click();
  await page.getByRole("button", { name: "All work" }).click();
  const work = page.locator(".cc-work");
  const search = work.getByRole("searchbox");
  await search.fill("Write a note");
  const match = work.locator(".cc-result").filter({ hasText: "Write a note" }).first();
  await match.click();
  await work.getByText("note.txt · +1 -0", { exact: true }).waitFor();
  await work.getByText("What changed").waitFor();
  await page.keyboard.press("Escape");
  await search.waitFor();
  expect(await search.inputValue()).toBe("Write a note");
  expect(await work.locator(".cc-result:focus").count()).toBe(1);
  await match.click();
  await work.getByRole("button", { name: "Stop this job" }).waitFor();
  await work.getByText("← Back").click();
  await search.waitFor();
  expect(await search.inputValue()).toBe("Write a note");
  await page.keyboard.press("Escape");
  fake.release();
  await page.locator(".cc-thread").getByText("Check the note.").waitFor();
  const review = page.locator(".cc-decision");
  await review.getByText("View changes").click();
  const workspace = page.locator("#workspace");
  const diff = workspace.locator(".combined-file[data-path='note.txt']");
  await diff.locator("summary").click();
  await diff.locator(".diff").waitFor();
  expect(existsSync(join(box.work, "note.txt"))).toBe(false);
  await workspace.getByRole("button", { name:"Close workspace" }).click();
  await review.getByText("Job details").click();
  const job = page.locator(".cc-work");
  await job.getByText("See every step", { exact: false }).click();
  await page.getByRole("button", { name: "Back to job", exact: false }).click();
  await job.getByText("What changed").waitFor();
  const missing = await job.locator(".cc-evidence h3", { hasText: "Not checked" }).locator("+ p").textContent();
  expect(missing).toContain("Manual review");
  expect(missing).not.toContain("### Changes");
  await page.keyboard.press("Escape");
  await review.getByText("Discard…").click();
  await job.locator(".discard-confirm").waitFor();
  await job.getByRole("button", { name: "No", exact: true }).click();
  await job.getByText("← Back").click();
  await review.getByText("Accept…").click();
  await job.locator(".accept-preview").waitFor();
  expect(existsSync(join(box.work, "note.txt"))).toBe(false);
  await job.locator(".accept-preview").getByText("Cancel", { exact: true }).click();
  expect(existsSync(join(box.work, "note.txt"))).toBe(false);
  if (await job.isVisible()) await page.keyboard.press("Escape");
  await review.getByText("Accept…").click();
  await job.getByRole("button", { name: "Accept 1 file", exact: true }).click();
  const result = page.locator(".cc-thread").getByText(/note-policy failed/);
  await result.waitFor();
  expect(await result.textContent()).not.toContain("are running");
  const lead = box.records().find(events => events[0]?.sessionId === id)!;
  const accepted = lead.findIndex(e => e.type === "worker_accepted");
  expect(accepted).toBeGreaterThan(-1);
  expect(lead.slice(accepted + 1).find(e => e.type === "check_run")).toMatchObject({ name: "note-policy", exitCode: 1 });
  expect(readFileSync(join(box.work, "note.txt"), "utf8")).toBe("note\n");
  expect(fake.requests).toHaveLength(4);
}, 60000);

test("accepting a finished worker while the lead is busy waits for explicit approval and idle", async () => {
  git("init", "-q", "-b", "main");
  git("-c","user.name=Test","-c","user.email=test@example.com","commit","--allow-empty","-qm","base");
  fake.script(
    { chunks: [], toolUse: { id: "one", name: "delegate", input: { jobs: [
      { agent: "editor", title: "Write a note", brief: "Write the note", access: "write" },
    ] } } },
    { chunks: [], toolUse: { id: "write", name: "write", input: { path: "note.txt", content: "done\n" } } },
    { chunks: ["Draft ready."] },
    { chunks: ["Still working", " and done."], holdLast: true },
  );
  core = await serve(box, { QM_ANTHROPIC_BASE_URL:fake.url });
  await page.goto(core.open);
  await page.getByRole("button",{name:"App menu"}).click();
  await page.getByRole("link",{name:"Command center"}).click();
  const started = await post("/api/sessions", {provider:"anthropic",model:"claude-sonnet-4-5",cwd:box.work,permissionLevel:"yolo",mode:"lead"});
  const {id} = await started.json() as {id:string};
  await page.getByRole("button",{name:"Continue conversation"}).click();
  await post("/api/sessions/"+id+"/messages",{text:"Prepare a note"});
  await page.locator(".cc-thread").getByText("Still working").waitFor({timeout:15000});
  const preview = page.locator(".cc-work .accept-preview");
  const apply = preview.getByRole("button",{name:"Accept 1 file when idle"});
  await page.locator(".cc-decision").getByText("Accept…").click();
  await apply.click({timeout:10000});
  const pending = preview.getByRole("button",{name:"Cancel pending accept"});
  await pending.click();
  expect(existsSync(join(box.work,"note.txt"))).toBe(false);
  await apply.click();
  await pending.waitFor();
  expect(existsSync(join(box.work,"note.txt"))).toBe(false);
  const accepted = page.waitForResponse(r=>r.url().endsWith("/accept"), {timeout:15000});
  fake.release();
  expect((await accepted).ok()).toBe(true);
  expect(readFileSync(join(box.work,"note.txt"),"utf8")).toBe("done\n");
  expect(box.records().flat().filter(e=>e.type === "worker_accepted")).toHaveLength(1);
},45000);
