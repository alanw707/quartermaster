import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";

/**
 * The verdict in the app (milestone nine, ticket 05), through `qm serve`: GET /api/sessions/:id/verdict
 * for a running session and an ended one, with each check's latest run and baseline and the verdict at
 * the end of each turn that changed files; GET /api/sessions/:id/check-output/:ref for a check's output.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const SONNET = { provider: "anthropic", model: "claude-sonnet-4-5" };

let fake: FakeProvider;
let box: Sandbox;
let core: Served | undefined;

beforeEach(async () => {
  fake = startFakeProvider();
  box = sandbox();
  await box.run(["login", "anthropic"], KEY + "\n");
});

afterEach(async () => {
  fake.release();
  await core?.stop();
  core = undefined;
  await fake.stop();
  box.cleanup();
});

const startCore = async () => (core = await serve(box, { QM_ANTHROPIC_BASE_URL: fake.url, QM_RETRY_BASE_MS: "0" }));
const post = (path: string, body: unknown) =>
  core!.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function writeProject(config: unknown) {
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify(config));
}

async function start(permissionLevel = "yolo"): Promise<string> {
  const response = await post("/api/sessions", { ...SONNET, cwd: box.work, permissionLevel });
  const body: any = await response.json();
  if (response.status !== 201) throw new Error(`start: ${response.status} ${JSON.stringify(body)}`);
  return body.id;
}

async function stream(id: string) {
  const response = await core!.api(`/api/sessions/${id}/events`);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const events: any[] = [];
  let buffered = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffered += decoder.decode(value, { stream: true });
      for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
        events.push(JSON.parse(buffered.slice(0, i)));
        buffered = buffered.slice(i + 1);
      }
    }
  })();
  return {
    events,
    async until(fits: (event: any) => boolean, ms = 30_000): Promise<any> {
      for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(10)) {
        const found = events.find(fits);
        if (found) return found;
      }
      throw new Error(`no such event; got ${JSON.stringify(events.map((e) => e.type))}`);
    },
  };
}

const recordOf = (id: string) => readFileSync(join(box.home, "sessions", `${id}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));

const verdictOf = async (id: string) => {
  const response = await core!.api(`/api/sessions/${id}/verdict`);
  expect(response.status).toBe(200);
  return (await response.json()) as any;
};

test("the verdict route: stale after an edit, a new failure beside its baseline, the turn's mark, the output, and the same once ended", async () => {
  writeProject({
    checks: [
      { name: "status", command: "Write-Output 'checking'; if (Test-Path broken.txt) { exit 1 } else { exit 0 }" },
      { name: "optional", command: "exit 0", required: false },
    ],
  });
  fake.script(
    { chunks: ["Breaking it."], toolUse: { id: "toolu_w1", name: "write", input: { path: "broken.txt", content: "broken" } }, usage: { input: 1000, output: 20 } },
    // Held, so the turn has not ended and the checks after it have not run: the baseline is stale.
    { chunks: ["Done, ", "all good."], holdLast: true, usage: { input: 1100, output: 10 } },
  );
  await startCore();
  const id = await start();
  const events = await stream(id);

  // Before anything: the checks, none run, no changes.
  const fresh = await verdictOf(id);
  expect(fresh).toMatchObject({ verified: false, changed: false, turns: [] });
  expect(fresh.checks.map((c: any) => [c.name, c.outcome, c.required])).toEqual([["status", "skipped", true], ["optional", "skipped", false]]);

  // The edit made, the turn not yet ended: the baseline ran before the edit, so it is stale.
  await post(`/api/sessions/${id}/messages`, { text: "break it" });
  await events.until((e) => e.type === "tool_result" && e.toolCallId === "toolu_w1");
  // The app is told the verdict changed with the file change, rather than having to ask after every result.
  await events.until((e) => e.type === "verdict_changed");
  let stale = await verdictOf(id);
  for (const deadline = Date.now() + 10_000; !stale.changed && Date.now() < deadline; stale = await verdictOf(id)) await Bun.sleep(20);
  expect(stale.checks[0]).toMatchObject({ outcome: "stale", outcomeWords: "stale", latest: { exitCode: 0, baseline: true }, baseline: { exitCode: 0, baseline: true } });
  expect(stale).toMatchObject({ verified: false, whyNot: ["status stale"], changed: true, turns: [{ toolCallIds: ["toolu_w1"], verified: false, whyNot: ["status stale"] }] });

  // The turn ends; the checks run after it (ticket 03), and the status check fails where its baseline passed.
  fake.release();
  await events.until((e) => e.type === "turn_ended");
  const failing = await verdictOf(id);
  expect(failing.checks[0]).toMatchObject({ outcome: "fail-new", outcomeWords: "failed (new)", latest: { exitCode: 1, tail: "checking" }, baseline: { exitCode: 0 } });
  expect(failing.checks[0].latest.words).toMatch(/^check status: failed, exit 1 /);
  expect(failing.checks[0].latest.baseline).toBeUndefined();
  expect(failing.checks[1]).toMatchObject({ outcome: "pass" });
  expect(failing.checks[1].baseline).toBeUndefined();
  expect(failing.turns).toEqual([{ toolCallIds: ["toolu_w1"], verified: false, whyNot: ["status failed (new)"] }]);

  // The whole output, from the session's Output Store; an output it does not have is a 404.
  const output = await core!.api(`/api/sessions/${id}/check-output/${failing.checks[0].latest.outputRef}`);
  expect(output.status).toBe(200);
  expect(((await output.json()) as any).output).toContain("checking");
  expect((await core!.api(`/api/sessions/${id}/check-output/${"0".repeat(64)}`)).status).toBe(404);
  expect((await core!.api(`/api/sessions/${id}/check-output/not-a-hash`)).status).toBe(404);
  expect((await core!.api("/api/sessions/no-such-session/verdict")).status).toBe(404);

  // Ended, it reads the same from the record alone.
  expect((await post(`/api/sessions/${id}/end`, {})).status).toBe(200);
  const ended = await verdictOf(id);
  expect(ended.checks.map((c: any) => c.outcome)).toEqual(["fail-new", "pass"]);
  expect(ended.turns).toEqual(failing.turns);
  expect(recordOf(id).at(-1).type).toBe("session_end");
}, 90_000);

test("an earlier turn keeps the verdict it had when the next turn's changes began", async () => {
  writeProject({ checks: { baseline: false, list: [{ name: "ok", command: "exit 0" }] } });
  fake.script(
    { chunks: [""], toolUse: { id: "toolu_a", name: "write", input: { path: "a.txt", content: "a" } }, usage: { input: 1000, output: 20 } },
    { chunks: ["First."], usage: { input: 1000, output: 10 } },
    { chunks: [""], toolUse: { id: "toolu_b", name: "write", input: { path: "b.txt", content: "b" } }, usage: { input: 1000, output: 20 } },
    // Held, so the second turn's edit is made but the checks after it have not run.
    { chunks: ["Sec", "ond."], holdLast: true, usage: { input: 1000, output: 10 } },
  );
  await startCore();
  const id = await start();
  const events = await stream(id);
  // The first turn's edit is checked at its end (ticket 03): it passes.
  await post(`/api/sessions/${id}/messages`, { text: "one" });
  await events.until((e) => e.type === "turn_ended");
  expect(events.events.find((e) => e.type === "checks_started")).toMatchObject({ afterTurn: true });
  await post(`/api/sessions/${id}/messages`, { text: "two" });
  await events.until((e) => e.type === "tool_result" && e.toolCallId === "toolu_b");
  let view = await verdictOf(id);
  for (const deadline = Date.now() + 10_000; view.turns.length < 2 && Date.now() < deadline; view = await verdictOf(id)) await Bun.sleep(20);
  expect(view.turns).toEqual([
    { toolCallIds: ["toolu_a"], verified: true, whyNot: [] },
    { toolCallIds: ["toolu_b"], verified: false, whyNot: ["ok stale"] },
  ]);
}, 90_000);
