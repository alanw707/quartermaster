/** Offline Windows stress check. Point QM_CLI at the matched desktop build. */
import assert from "node:assert/strict";
import { basename, join } from "node:path";
import { statSync, writeFileSync } from "node:fs";
import { startFakeProvider, type Script } from "../test/fake-provider.ts";
import { sandbox } from "../test/harness.ts";
import { desktopWindow } from "./bench-webview.ts";

const box = sandbox();
const fake = startFakeProvider();
let core: Awaited<ReturnType<typeof desktopWindow>> | undefined;
const times: Record<string, number> = {};
async function measure<T>(label: string, action: () => Promise<T>) {
  const start = performance.now();
  const result = await action();
  times[label] = Math.round(performance.now() - start);
  console.log(label, times[label], "ms");
  return result;
}

try {
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
  writeFileSync(join(box.home, "config.json"), JSON.stringify({ retro: { auto: "off" } }));
  writeFileSync(join(box.work, "notes.txt"), "project notes ".repeat(30));
  const prompts: string[] = [];
  const replies: Script[] = [];
  // 101 turns of five requests and a final turn of four in the SAME session.
  for (let turn = 1; turn <= 102; turn++) {
    prompts.push("Review notes for step " + turn);
    for (let i = 0; i < (turn === 102 ? 3 : 4); i++) {
      replies.push({ chunks: [], toolUse: { id: "toolu_" + turn + "_" + i, name: "read", input: { path: "notes.txt" } } });
    }
    replies.push({ chunks: ["Reviewed step " + turn + "."] });
  }
  fake.script(...replies);
  const result = await measure("generate", () => box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5"],
    prompts.join("\n") + "\n", { QM_ANTHROPIC_BASE_URL: fake.url }));
  assert.equal(result.code, 0, result.stderr.slice(-240));
  assert.equal(fake.requests.length, 509);
  fake.requests.length = 0;
  assert.equal(box.recordFiles().length, 1);
  const file = box.recordFiles()[0]!;
  console.log("record bytes", statSync(file).size);
  const id = basename(file, ".jsonl");
  core = await desktopWindow(box, fake.url, false);
  const { page, api } = core;
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  const link = page.locator('#sidebar [data-session="' + id + '"]').getByRole("link");
  await link.waitFor();
  await measure("archive", async () => {
    await link.click();
    await page.locator("#exchange").getByText("Reviewed step 102.", { exact:true }).waitFor();
  });
  await measure("request list", async () => {
    await page.locator(".archive-requests > summary").click();
    await page.locator("#requests-pager", { hasText: "Requests 501–509 of 509" }).waitFor();
    assert.equal(await page.locator("#requests tbody tr").count(), 9);
  });
  for (const n of [509, 1]) {
    await measure("inspect " + n, async () => {
      const res = await api("/api/sessions/" + id + "/requests/" + n);
      assert.equal(res.status, 200);
      const detail = await res.json() as { verified: boolean; index: number };
      assert.equal(detail.verified, true);
      assert.equal(detail.index, n);
    });
  }
  await measure("continue", async () => {
    const res = await api("/api/sessions/" + id + "/continue", {method:"POST"});
    assert(res.ok, "Continue failed: " + res.status);
    await page.locator('#sidebar [data-session="' + id + '"] .status', {hasText: "idle"}).waitFor();
    await link.click();
    await page.locator("#live").getByText("Reviewed step 102.", {exact:true}).waitFor();
  });
  fake.script({chunks:["Still responsive."]});
  const input = page.locator("#composer textarea");
  await input.fill("One more step");
  await measure("request 510", async () => {
    await input.press("Enter");
    await page.locator("#live").getByText("Still responsive.",{exact:true}).waitFor();
  });
  assert.equal(fake.requests.length, 1);
  assert.equal(box.recordFiles().length, 1);
  const final = await api("/api/sessions/" + id + "/requests");
  assert.equal((await final.json() as { requests: unknown[] }).requests.length, 510);
  assert.deepEqual(errors, []);
  // Leave headroom for Windows scheduler variance. Catch a return to multi-second stalls.
  for (const name of ["archive", "request list", "inspect 509", "inspect 1", "request 510"]) {
    assert(times[name]! < 2000, name + " took " + times[name] + " ms");
  }
} finally {
  try { await core?.stop(); } finally { await fake.stop(); box.cleanup(); }
}
