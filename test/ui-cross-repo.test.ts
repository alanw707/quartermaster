import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, eventually, type Served } from "./harness.ts";
import { planOf } from "../src/plan-draft.ts";

test("cross-repo delegation requires target selection and separate acceptance on the reviewed branch", async () => {
  const box = sandbox();
  const fake = startFakeProvider();
  const browser = await chromium.launch({ channel: "msedge" });
  let core: Served | undefined;
  const git = (repo: string, ...args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", repo, ...args]);
    if (r.exitCode) throw Error(r.stderr.toString());
  };
  try {
    const other = join(box.work, "..", "ui-project");
    for (const repo of [box.work, other]) {
      mkdirSync(repo, { recursive: true });
      git(repo, "init", "-q", "-b", "main");
      writeFileSync(join(repo, "shared.txt"), "original\n");
      git(repo, "add", ".");
      git(repo, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-qm", "fixture");
    }
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    const app = core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url });
    const post = (path: string, data: unknown) => app.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.goto(app.open);
    const create = async (cwd: string) => {
      const { id } = await (await post("/api/sessions", { cwd, provider: "anthropic", model: "claude-sonnet-4-5", permissionLevel: "yolo" })).json() as { id: string };
      await page.locator(`#sidebar [data-session="${id}"]`).getByRole("link").click();
      await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
      return id;
    };
    const target = await create(other);
    const source = await create(box.work);
    const draft = { kind: "workers", name: "UI update", goal: "Update UI", workers: [{ brief: "Edit shared.txt", access: "write", files: ["shared.txt"] }] };
    const route = `/api/sessions/${source}/delegate-to/${target}`;
    const plan = planOf(draft);
    const confirmTarget = await app.json(route);
    expect(confirmTarget.root).toBe(other);
    expect((await post(route, { plan })).status).toBe(409);
    expect((await post(route, { plan, confirmTarget: { ...confirmTarget, branch: "wrong" } })).status).toBe(409);
    plan.steps[0]!.jobs[0]!.files = [join(box.work, "shared.txt")];
    expect((await post(route, { plan, confirmTarget })).status).toBe(400);
    expect(fake.requests).toHaveLength(0);
    fake.script({ chunks: ["```qm-plan\n" + JSON.stringify(draft) + "\n```\n"] },
      { chunks: [], toolUse: { id: "r1", name: "read", input: { path: "shared.txt" } } },
      { chunks: [], toolUse: { id: "e1", name: "edit", input: { path: "shared.txt", oldText: "original", newText: "updated" } } },
      { chunks: ["Updated UI."] });
    await post(`/api/sessions/${source}/messages`, { text: "Plan the update" });
    const picker = page.getByRole("combobox", { name: "Target repository" });
    await picker.selectOption(target);
    const start = page.getByRole("button", { name: "Start workers" });
    expect(await start.isDisabled()).toBe(true);
    const send = page.getByRole("checkbox", { name: /Send this plan/ });
    await send.check();
    // A commit after the choice: refused, then the same target can be confirmed as it now is.
    git(other, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "later");
    await start.click();
    await page.getByText("The target changed. Check it and confirm again.").waitFor();
    expect(await start.isDisabled()).toBe(true);
    await send.check();
    await start.click();
    const base = `/api/sessions/${target}`;
    const run = await eventually("workers done", async () => {
      const state = await app.json(base + "/run");
      return !state.busy && state.desktopRun?.call && state.desktopRun;
    }, { timeout: 40000 });
    expect(run.status).toBe("complete");
    const group = base + "/combined/" + run.call;
    const { workerId } = (await app.json(group)).workers[0];
    const preview = async () => (await post(group + "/accept/plan", { workerId })).json() as Promise<{ planToken: string }>;
    const first = await preview();
    expect(first.planToken).toBeTruthy();
    expect((await post(group + "/accept", first)).status).toBe(409);
    // Sent once: the source's card says so when shown again, and the core refuses a second send.
    await page.locator(`#sidebar [data-session="${source}"]`).getByRole("link").first().click();
    await page.locator(".plan-card").getByText(/^Sent to .*ui-project$/).waitFor();
    const again = await post(route, { plan: planOf(draft), confirmTarget: await app.json(route) });
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("already sent");
    await page.locator(`#sidebar [data-session="${target}"]`).getByRole("link").first().click();
    const second = await preview();
    git(other, "switch", "-qc", "other");
    expect((await post(group + "/accept", { ...second, confirmTarget: target })).status).toBe(409);
    git(other, "switch", "-q", "main");
    expect(readFileSync(join(other, "shared.txt"), "utf8").trim()).toBe("original");
    // Rewritten history blocks acceptance; a commit added on the same branch does not.
    const head = Bun.spawnSync(["git", "-C", other, "rev-parse", "HEAD"]).stdout.toString().trim();
    const third = await preview();
    git(other, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "--amend", "--allow-empty", "-m", "rewritten");
    expect((await post(group + "/accept", { ...third, confirmTarget: target })).status).toBe(409);
    git(other, "reset", "-q", "--soft", head);
    const stale = await preview();
    git(other, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "added");
    const refused = await post(group + "/accept", { ...stale, confirmTarget: target });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("Preview");
    expect(readFileSync(join(other, "shared.txt"), "utf8").trim()).toBe("original");
    const final = await preview();
    expect((await post(group.replace(target, source) + "/accept", { ...final, confirmTarget: source })).status).toBe(409);
    await page.getByRole("button", { name: "Reports", exact: true }).click();
    await page.getByRole("button", { name: "Review worker changes" }).click();
    await page.getByRole("button", { name: "Review changes", exact: true }).click();
    const accept = page.getByRole("button", { name: "Accept 1 file", exact: true });
    await accept.waitFor();
    expect(await accept.isDisabled()).toBe(true);
    await page.getByRole("checkbox", { name: /Apply only to .*ui-project.*main/ }).check();
    const accepted = page.waitForResponse(r => r.url().endsWith(group + "/accept"));
    await accept.click();
    expect((await accepted).ok()).toBe(true);
    expect(readFileSync(join(other, "shared.txt"), "utf8").trim()).toBe("updated");
    expect(readFileSync(join(box.work, "shared.txt"), "utf8").trim()).toBe("original");
  } finally {
    await browser.close();
    await core?.stop();
    await fake.stop();
    box.cleanup();
  }
}, 90000);
