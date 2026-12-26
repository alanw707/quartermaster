import { expect, test } from "bun:test";
import { basename, join } from "node:path";
import { renameSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { sandbox, serve } from "./harness.ts";
import { startFakeProvider } from "./fake-provider.ts";

async function fixture() {
  const box = sandbox();
  const fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  let core = await serve(box, env);
  const browser = await chromium.launch({ channel: "msedge" });
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  let launches = 0;
  page.on("request", r => { if (r.method() === "POST" && new URL(r.url()).pathname === "/api/sessions") launches++; });
  const repos = ["api", "web"].map(name => join(box.work, name));
  for (const cwd of repos) {
    expect(Bun.spawnSync(["git", "init", "-q", cwd]).exitCode).toBe(0);
    expect(Bun.spawnSync(["git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-qm", "fixture"], { cwd }).exitCode).toBe(0);
  }
  const change = async (input: object) => {
    const res = await core.api("/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
    expect(res.ok).toBe(true);
    return await res.json() as import("../src/serve/projects-api.ts").Projects;
  };
  const project = (await change({ action: "create", name: "Billing", revision: 0 })).projects[0]!.id;
  await change({ project, action: "story", text: "Goal: check billing", revision: 1 });
  for (const [i, path] of repos.entries()) await change({ project, action: "link", path, revision: 2 + i });
  await page.goto(core.open);
  const choose = async (path: string) => {
    await button("App menu").click();
    await page.locator("#app-menu").getByRole("link", { name: "Projects", exact: true }).click();
    await button("Work in " + basename(path)).click();
    await page.getByLabel("Project folder", { exact: true }).waitFor();
  };
  const start = async () => {
    await button("Start").click();
    await page.getByText("Session started", { exact: false }).first().waitFor();
    expect(await button("Open session").count()).toBe(1);
    expect(await button("Retry link").count()).toBe(1);
    expect(await page.locator("#new-session-form").count()).toBe(0);
  };
  const draft = page.locator("#composer textarea");
  const linked = async () => {
    const state = await core.json("/api/projects") as import("../src/serve/projects-api.ts").Projects;
    return state.projects.find(p => p.id === project)!.stories[0]?.sessions ?? [];
  };
  return { box, page, button, choose, start, repos, draft, change, linked, launches: () => launches,
    async restart() { await page.close(); await core.stop(); core = await serve(box, env); },
    async cleanup() { await browser.close(); await core.stop(); const sent = fake.requests.length; await fake.stop(); box.cleanup(); expect(sent).toBe(0); } };
}

test("stale story launch retries only the link across two repositories and survives restart", async () => {
  const f = await fixture();
  try {
    for (const path of f.repos) {
      await f.choose(path);
      await f.button("Start").click();
      await f.draft.waitFor();
      expect(await f.draft.inputValue()).toBe("Story (reference only):\nGoal: check billing");
      expect(await f.page.locator("#goal-preview").count()).toBe(0);
    }
    expect(f.box.records().map(events => events[0]!.cwd).sort()).toEqual([...f.repos].sort());
    await f.choose(f.repos[0]!);
    await f.change({ action: "create", name: "Other", revision: 6 });
    await f.start();
    expect(await f.linked()).toHaveLength(2);
    await f.button("Retry link").click();
    expect(await f.draft.inputValue()).toBe("Story (reference only):\nGoal: check billing");
    expect(f.launches()).toBe(3);
    const ids = await f.linked();
    expect(new Set(ids).size).toBe(3);
    expect(ids).toHaveLength(3);
    await f.restart();
    expect(await f.linked()).toEqual(ids);
    expect(f.box.records()).toHaveLength(3);
  } finally { await f.cleanup(); }
}, 35000);

test("a replaced story cannot capture the session; open retains its draft", async () => {
  const f = await fixture();
  try {
    await f.choose(f.repos[0]!);
    const path = join(f.box.home, "projects.json");
    const state = JSON.parse(readFileSync(path, "utf8"));
    state.revision++;
    state.projects[0].stories[0].id = crypto.randomUUID();
    writeFileSync(path, JSON.stringify(state));
    await f.start();
    await f.button("Retry link").click();
    await f.page.getByText(/original story is unavailable/i).waitFor();
    expect(await f.linked()).toEqual([]);
    await f.button("Open session").click();
    expect(await f.draft.inputValue()).toContain("Goal: check billing");
    expect(f.launches()).toBe(1);
  } finally { await f.cleanup(); }
}, 25000);

test("unavailable folder leaves the original start form retryable", async () => {
  const f = await fixture();
  try {
    const path = f.repos[0]!;
    await f.choose(path);
    renameSync(path, path + "-offline");
    await f.button("Start").click();
    await f.page.locator("#new-session-form [role=alert]").waitFor();
    expect(f.box.records()).toHaveLength(0);
    renameSync(path + "-offline", path);
    await f.button("Start").click();
    expect(await f.draft.inputValue()).toContain("Goal: check billing");
    expect(await f.linked()).toHaveLength(1);
  } finally { await f.cleanup(); }
}, 25000);

test("lost link acknowledgement is reconciled without replaying the mutation", async () => {
  const f = await fixture();
  try {
    await f.choose(f.repos[0]!);
    let writes = 0;
    await f.page.route("**/api/projects", async route => {
      if (route.request().method() !== "POST") return route.continue();
      writes++;
      await route.fetch();
      await route.fulfill({ status: 503, json: { error: "Response lost" } });
    });
    await f.start();
    expect(await f.linked()).toHaveLength(1);
    await f.button("Retry link").click();
    await f.draft.waitFor();
    expect(writes).toBe(1);
    expect(f.launches()).toBe(1);
  } finally { await f.cleanup(); }
}, 25000);

test("Open session restores the story after a failed session detail fetch", async () => {
  const f = await fixture();
  try {
    await f.choose(f.repos[0]!);
    await f.page.route(/\/api\/sessions\/[0-9a-f-]+$/, r => r.fulfill({ status: 503, json: { error: "Session details unavailable" } }), { times: 1 });
    await f.start();
    await f.button("Open session").click();
    expect(await f.draft.inputValue()).toBe("Story (reference only):\nGoal: check billing");
    expect(f.launches()).toBe(1);
    expect(await f.linked()).toEqual([]);
  } finally { await f.cleanup(); }
}, 25000);
