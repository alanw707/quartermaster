import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startFakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Served } from "./harness.ts";

test("restore from Storage, restart offline, replay and inspect changes sharing a checkpoint", async () => {
  const box = sandbox(), project = sandbox();
  const fake = startFakeProvider();
  const browser = await chromium.launch({channel:"msedge"});
  let core: Served | undefined;
  try {
    await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
    writeFileSync(join(box.home, "config.json"), JSON.stringify({ permissionLevel: "yolo" }));
    for (const path of ["one.txt", "two.txt"]) {
      fake.script({chunks:[],toolUse:{name:"write",input:{path,content:"shared bytes\n"}}},{chunks:["Done."]});
      const result = await project.run(["run","--provider","anthropic","--model","claude-sonnet-4-5"], "go\n", {QM_HOME: box.home, QM_ANTHROPIC_BASE_URL: fake.url});
      expect(result.code).toBe(0);
    }
    const id = String(box.records().find(events => events.some(e => e.type === "file_changed" && e.path === "one.txt"))![0]!.sessionId);
    const record = join(box.home, "sessions", id + ".jsonl");
    // Simulate an interruption before session_end and disconnect the project drive.
    const original = readFileSync(record, "utf8").trimEnd().split("\n").filter(line => JSON.parse(line).type !== "session_end").join("\n") + "\n";
    writeFileSync(record, original);
    renameSync(project.work, project.work + "-offline");
    const draft = join(box.home, "sessions", id + ".draft.txt");
    writeFileSync(draft, "Keep me");
    expect((await box.run(["sessions", "delete", id])).code).toBe(0);
    const generated = join(box.home, "worktrees", "example", "target");
    mkdirSync(generated, {recursive:true});
    writeFileSync(join(generated, "build"), "1234");
    core = await serve(box);
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(core.open);
    const button = (name:string) => page.getByRole("button", {name,exact:true});
    await button("App menu").click();
    await page.locator("#app-menu").getByRole("link", {name:"Storage & maintenance"}).click();
    await button("Measure worktree sizes").click();
    await page.getByText(/Build and dependency paths 4 B/).waitFor();
    await button("Preview restore").click();
    await button("Restore linked sessions").waitFor();
    await page.getByText(/1 interrupted/).waitFor();
    expect((await core.json("/api/maintenance")).trashRecords).toBe(1);
    await button("Restore linked sessions").click();
    await page.getByText(/Restored 1 session/).waitFor();
    await page.close();
    await core.stop();
    core = await serve(box);
    expect(readFileSync(record, "utf8")).toBe(original);
    expect(readFileSync(draft, "utf8")).toBe("Keep me");
    expect((await core.json("/api/maintenance")).trashRecords).toBe(0);
    expect(JSON.stringify(await core.json(`/api/sessions/${id}/changes`))).toContain("shared bytes");
    const replay = await box.run(["replay",id]);
    expect(replay.code).toBe(0);
    expect(replay.stdout).toContain("Verified: every request rebuilds byte for byte");
    expect(fake.requests).toHaveLength(4);
  } finally { await browser.close(); await core?.stop(); await fake.stop(); project.cleanup(); box.cleanup(); }
}, 60000);
