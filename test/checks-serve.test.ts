import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, serve, type Sandbox, type Served } from "./harness.ts";
import { verdict } from "../src/checks/verdict.ts";
import { exchange } from "../src/exchange.ts";

/**
 * Checks run by the harness (milestone nine, tickets 01 and 02), through
 * `qm serve` as the app drives it: `/verify` runs the project's checks, each
 * recorded as `check_run` with its file state and output, a check needing
 * approval asks as a shell call would, and the baseline runs before the first
 * turn. Every record still passes the rebuild check (the sandbox's cleanup).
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

test("/verify runs every check, records each as check_run with its file state and output, and the verdict reads them", async () => {
  writeProject({
    checks: {
      baseline: false,
      list: [
        { name: "pass", command: "Write-Output 'all good'; exit 0" },
        { name: "fail", command: "Write-Output 'one failure'; exit 3" },
        { name: "gone", command: "qm-no-such-command-xyz --flag" },
        { name: "slow", command: "Start-Sleep -Seconds 20", timeoutSeconds: 1, required: false },
      ],
    },
  });
  fake.script({ chunks: ["Done."], usage: { input: 1000, output: 20 } });
  await startCore();
  const id = await start();
  const events = await stream(id);
  // The composer offers it, and running it starts the checks.
  const commands: any = await (await core!.api(`/api/sessions/${id}/commands`)).json();
  expect(commands.commands.find((c: any) => c.name === "verify")).toMatchObject({ startsTurn: true, whileBusy: false });
  const ran = await post(`/api/sessions/${id}/commands/verify`, {});
  expect(ran.status).toBe(202);
  const ended = await events.until((e) => e.type === "checks_ended");
  expect(events.events.find((e) => e.type === "checks_started")).toMatchObject({ names: ["pass", "fail", "gone", "slow"], baseline: false });
  expect(ended).toMatchObject({ verified: false, whyNot: ["fail failed (new)", "gone command not found"] });
  expect(ended.checks.map((c: any) => c.outcome)).toEqual(["pass", "fail-new", "missing", "timeout"]);

  const runs = recordOf(id).filter((e) => e.type === "check_run");
  expect(runs.map((r) => r.name)).toEqual(["pass", "fail", "gone", "slow"]);
  expect(runs[0]).toMatchObject({ command: "Write-Output 'all good'; exit 0", exitCode: 0, permission: { decision: "allowed", how: "yolo" }, head: null });
  expect(runs[0].tail).toBe("all good");
  expect(runs[1]).toMatchObject({ exitCode: 3, tail: "one failure" });
  expect(runs[2]).toMatchObject({ missing: true });
  expect(runs[3]).toMatchObject({ timedOut: true });
  expect(runs[3].exitCode).toBeUndefined();
  // Every run on the same files has the same state; the whole output is kept by its SHA-256 beside the record.
  expect(new Set(runs.map((r) => r.fileState)).size).toBe(1);
  const kept = join(box.home, "sessions", `${id}.outputs`, `${runs[1].outputRef}.txt`);
  expect(existsSync(kept)).toBe(true);
  expect(readFileSync(kept, "utf8")).toContain("one failure");
  // Each result was told on the stream as recorded, with the command line's words.
  const told = events.events.filter((e) => e.type === "check_run");
  expect(told.map((e) => e.cli.err)).toEqual([
    expect.stringMatching(/^qm: check pass: passed \(\d+\.\ds\)\n$/),
    expect.stringMatching(/^qm: check fail: failed, exit 3 /),
    "qm: check gone: command not found\n",
    expect.stringMatching(/^qm: check slow: timed out after /),
  ]);
  // The Exchange shows them; nothing was sent to the model.
  expect(exchange(recordOf(id)).filter((i) => i.kind === "check_run").map((i: any) => i.passed)).toEqual([true, false, false, false]);
  expect(recordOf(id).some((e) => e.type === "request")).toBe(false);

  // A turn after them is a turn as before: the record still rebuilds (checked at cleanup).
  await post(`/api/sessions/${id}/messages`, { text: "carry on" });
  await events.until((e) => e.type === "turn_ended");
  expect(verdict(recordOf(id)).checks.map((c) => c.outcome)).toEqual(["pass", "fail-new", "missing", "timeout"]);
}, 90_000);

test("a check the rules would ask about asks, as a shell call does: denied, it is skipped; allowed, it runs", async () => {
  writeProject({ checks: { baseline: false, list: [{ name: "first", command: "exit 0" }, { name: "second", command: "exit 0" }] } });
  await startCore();
  const id = await start("ask");
  const events = await stream(id);
  expect((await post(`/api/sessions/${id}/verify`, {})).status).toBe(202);
  // While they run, a message waits, as during a turn.
  const first = await events.until((e) => e.type === "permission_asked");
  expect(first).toMatchObject({ name: "shell", arguments: { command: "exit 0", timeout: 600 } });
  expect(first.description).toContain('(the check "first")');
  expect((await post(`/api/sessions/${id}/messages`, { text: "too soon" })).status).toBe(409);
  await post(`/api/sessions/${id}/permissions/${first.toolCallId}`, { answer: "deny" });
  const second = await events.until((e) => e.type === "permission_asked" && e.toolCallId !== first.toolCallId);
  await post(`/api/sessions/${id}/permissions/${second.toolCallId}`, { answer: "allow" });
  await events.until((e) => e.type === "checks_ended");
  const runs = recordOf(id).filter((e) => e.type === "check_run");
  expect(runs[0]).toMatchObject({ name: "first", skipped: "denied", permission: { decision: "denied", by: "user", how: "asked" } });
  expect(runs[0].outputRef).toBeUndefined();
  expect(runs[1]).toMatchObject({ name: "second", exitCode: 0, permission: { decision: "allowed", by: "user", how: "asked" } });
  // Not tool calls: the record has no `permission` events for them.
  expect(recordOf(id).filter((e) => e.type === "permission")).toEqual([]);
}, 60_000);

test("the baseline runs the required checks on the starting state before the first turn; a later edit makes their results stale", async () => {
  writeProject({
    checks: [
      // Fails once broken.txt is there: the session's write below breaks it.
      { name: "status", command: "if (Test-Path broken.txt) { exit 1 } else { exit 0 }" },
      { name: "optional", command: "exit 0", required: false },
    ],
  });
  fake.script(
    { chunks: ["Breaking it."], toolUse: { id: "toolu_w1", name: "write", input: { path: "broken.txt", content: "broken" } }, usage: { input: 1000, output: 20 } },
    { chunks: ["Written."], usage: { input: 1100, output: 10 } },
  );
  await startCore();
  const id = await start();
  const events = await stream(id);
  await post(`/api/sessions/${id}/messages`, { text: "break it" });
  await events.until((e) => e.type === "turn_ended");
  const record = recordOf(id);
  const baseline = record.filter((e) => e.type === "check_run");
  // Only the required check, marked, before the turn's first message.
  expect(baseline).toHaveLength(1);
  expect(baseline[0]).toMatchObject({ name: "status", baseline: true, exitCode: 0 });
  expect(baseline[0].seq).toBeLessThan(record.find((e) => e.type === "user_message").seq);
  expect(events.events.find((e) => e.type === "checks_started")).toMatchObject({ names: ["status"], baseline: true });
  expect(verdict(record).checks.map((c) => c.outcome)).toEqual(["stale", "skipped"]);

  // /verify now: the baseline has run, so every check runs as usual, and the failure is new.
  await post(`/api/sessions/${id}/verify`, {});
  await events.until((e) => e.type === "checks_ended" && e !== events.events.find((x) => x.type === "checks_ended"));
  const after = recordOf(id).filter((e) => e.type === "check_run");
  expect(after.map((r) => [r.name, r.baseline ?? false, r.exitCode])).toEqual([
    ["status", true, 0],
    ["status", false, 1],
    ["optional", false, 0],
  ]);
  expect(after[1].fileState).not.toBe(after[0].fileState);
  expect(verdict(recordOf(id))).toMatchObject({ verified: false, whyNot: ["status failed (new)"] });
}, 60_000);
