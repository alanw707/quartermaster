import { rememberBaseline } from "../src/checks/timing.ts";
import { filledCheck } from "../src/checks/config.ts";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

// `qm verify` and `qm run`'s verdict line (milestone nine, ticket 05), over the fake provider. The
// sandbox's cleanup runs the rebuild check (ADR-0013) over each record, `check_run`s appended included.

let box: Sandbox | undefined;
let fake: FakeProvider | undefined;

afterEach(async () => {
  await fake?.stop();
  fake = undefined;
  box?.cleanup();
  box = undefined;
});

function writeProject(config: unknown) {
  mkdirSync(join(box!.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box!.work, ".quartermaster", "config.json"), JSON.stringify(config));
}

async function setUp(): Promise<void> {
  box = sandbox();
  fake = startFakeProvider();
  await box.run(["login", "anthropic"], "sk-ant-test-0000-not-a-real-key\n");
}

const runSession = (permissions: string, text: string) =>
  box!.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", permissions], text, { QM_ANTHROPIC_BASE_URL: fake!.url });

const checkRuns = () => box!.records()[0]!.filter((event) => event.type === "check_run");

test("qm run ends with the verdict; qm verify --status prints it, qm verify runs the checks, records them and prints it beside the baseline", async () => {
  await setUp();
  writeProject({
    checks: [
      { name: "status", command: "Write-Output 'checking'; if (Test-Path broken.txt) { exit 1 } else { exit 0 }" },
      { name: "lint", command: "exit 0", required: false },
    ],
  });
  fake!.script(
    { chunks: ["Breaking it."], toolUse: { id: "toolu_w1", name: "write", input: { path: "broken.txt", content: "broken" } } },
    { chunks: ["Done, all tests pass."] },
  );
  const run = await runSession("yolo", "break it\n");
  expect(run.code).toBe(0);
  // The baseline ran before the turn; the checks ran again after it (ticket 03), and the edit broke status.
  // The after-turn run's line is the verdict on the final files: qm run does not say it twice.
  expect(run.stderr).toEndWith("qm: not verified: status failed (new).\n");
  expect(run.stderr).not.toContain("qm: Not verified");
  const id = String(box!.records()[0]![0]!.sessionId);
  expect(checkRuns().map((r) => [r.name, r.exitCode, r.baseline ?? false])).toEqual([
    ["status", 0, true],
    ["status", 1, false],
    ["lint", 0, false],
  ]);

  // --status prints the verdict as recorded, running nothing.
  const status = await box!.run(["verify", id, "--status"]);
  expect(status.code).toBe(2);
  expect(status.stdout).toMatch(/^ {2}status: failed \(new\) · \S+ · baseline passed\n {2}lint: passed \(optional\) · \S+ · no baseline\nNot verified: status failed \(new\)\.\n$/);
  expect(checkRuns()).toHaveLength(3);

  const verify = await box!.run(["verify", id]);
  expect(verify.code).toBe(2);
  expect(verify.stderr).toContain("qm: running 2 checks in ");
  expect(verify.stderr).toMatch(/qm: check status: failed, exit 1 \(/);
  expect(verify.stderr).toMatch(/qm: check lint: passed \(/);
  expect(verify.stdout).toMatch(/^ {2}status: failed \(new\) · \S+ · baseline passed\n {2}lint: passed \(optional\) · \S+ · no baseline\nNot verified: status failed \(new\)\.\n$/);
  const runs = checkRuns();
  expect(runs.map((r) => [r.name, r.exitCode, r.baseline ?? false])).toEqual([
    ["status", 0, true],
    ["status", 1, false],
    ["lint", 0, false],
    ["status", 1, false],
    ["lint", 0, false],
  ]);
  expect(runs[3]).toMatchObject({ tail: "checking", permission: { decision: "allowed", how: "yolo" } });
  // Recorded after the session's end, numbered on from it.
  const record = box!.records()[0]!;
  expect(record.findIndex((e) => e.type === "check_run" && e.seq === runs[3]!.seq)).toBeGreaterThan(record.findIndex((e) => e.type === "session_end"));

  // Fixed (outside the session, so the file state is the same): verified.
  rmSync(join(box!.work, "broken.txt"));
  const fixed = await box!.run(["verify", id]);
  expect(fixed.code).toBe(0);
  expect(fixed.stdout).toEndWith("Verified.\n");
}, 90_000);

test("qm verify asks as a shell call would at the session's level; a session that changed nothing ends without a verdict line", async () => {
  await setUp();
  writeProject({ checks: { baseline: false, list: [{ name: "first", command: "exit 0" }, { name: "second", command: "exit 0" }] } });
  fake!.script({ chunks: ["Just talking."] });
  const run = await runSession("ask", "hello\n");
  expect(run.code).toBe(0);
  expect(run.stderr).not.toContain("erified");
  const id = String(box!.records()[0]![0]!.sessionId);

  const verify = await box!.run(["verify", id], "n\ny\n");
  expect(verify.stdout).toContain('(the check "first")\nAllow? [y]es · [n]o · [a]lways ');
  expect(verify.stdout).toContain('(the check "second")');
  expect(verify.stdout).toContain("  first: not run · no baseline\n");
  expect(verify.stdout).toContain("Not verified: first not run.\n");
  expect(verify.code).toBe(2);
  expect(checkRuns().map((r) => [r.name, r.skipped, r.exitCode])).toEqual([
    ["first", "denied", undefined],
    ["second", undefined, 0],
  ]);
}, 60_000);

test("qm verify is told what is wrong", async () => {
  await setUp();
  const usage = await box!.run(["verify"]);
  expect(usage.code).toBe(1);
  expect(usage.stderr).toContain("usage: qm verify <session> [--status]");
  const missing = await box!.run(["verify", "no-such-session"]);
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain('no session "no-such-session"');
  expect((await box!.run(["help"])).stdout).toContain("qm verify <session> [--status]");
}, 60_000);

test("browser tools record evidence and an ended session can repeat its visual check", async () => {
  const app = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: () => new Response("<button>Ready</button>", { headers: { "content-type": "text/html" } }),
  });
  try {
    await setUp();
    writeProject({ checks: [{ name: "Ready", kind: "visual", url: app.url.href, expectText: "Ready" }] });
    fake!.script(
      { chunks: [], toolUse: { id: "toolu_open", name: "browser", input: { action: "open", url: app.url.href } } },
      { chunks: [], toolUse: { id: "toolu_capture", name: "browser", input: { action: "screenshot", evidence: "Ready" } } },
      { chunks: ["Finished."] },
    );
    const run = await runSession("yolo", "Capture the local page.\n");
    expect(run.code).toBe(0);
    const record = box!.records()[0]!;
    const capture = record.find(e => e.type === "browser_action" && e.action === "screenshot");
    expect(capture).toMatchObject({ evidence: { kind: "check", name: "Ready" }, screenshot: { sha256: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    const verify = await box!.run(["verify", String(record[0]!.sessionId)]);
    expect(verify.stdout).toContain("Ready: passed");
    expect(verify.code).toBe(0);
    expect(checkRuns().at(-1)?.visual).toMatchObject({ actual: { bytes: expect.any(Number) } });
  } finally {
    app.stop(true);
  }
}, 60000);

test("a known slow baseline asks once, with normal command permissions still enforced", async () => {
  await setUp();
  const checks = [{ name: "slow", command: "exit 0" }, { name: "another", command: "exit 0" }];
  writeProject({ checks });
  rememberBaseline(box!.work, checks.map(filledCheck), 125000, box!.home);
  fake!.script({ chunks: ["Ready."] });
  const first = await runSession("ask", "hello\ny\nn\nn\n");
  expect(first.stdout.match(/Required checks took 125 seconds/g)).toHaveLength(1);
  expect(checkRuns().map(r => r.skipped)).toEqual(["denied", "denied"]);
});

test("declining a slow baseline skips the starting checks without treating them as passed", async () => {
  await setUp();
  const checks = [{ name: "slow", command: "exit 0" }];
  writeProject({ checks });
  rememberBaseline(box!.work, checks.map(filledCheck), 121000, box!.home);
  fake!.script({ chunks: ["Ready."] });
  const result = await runSession("ask", "hello\nn\n");
  expect(result.stdout).toContain("Run a starting baseline?");
  expect(checkRuns()).toHaveLength(0);
  expect(box!.records()[0]!.some(e => e.type === "baseline_decided" && e.decision === "denied")).toBe(true);
});

test("archived verification follows restores and the last resumed definition including its parser", async () => {
  await setUp();
  writeProject({ checks: [{name: "fixture", command: "exit 0"}] });
  fake!.script(
    {chunks: [], toolUse: {id: "marker", name: "write", input: {path: "marker.txt", content: "yes"}}},
    {chunks: ["Created."]}, {chunks: ["Continued."]},
  );
  expect((await runSession("yolo", "write the marker\n")).code).toBe(0);
  const id = String(box!.records()[0]![0]!.sessionId);
  const status = () => box!.run(["verify", id, "--status"]);
  expect((await status()).code).toBe(0);
  expect((await box!.run(["restore", id, "--turn", "1", "--yes"])).code).toBe(0);
  expect((await status()).stdout).toContain("fixture: stale");
  expect((await box!.run(["verify", id])).code).toBe(0);
  const command = "Write-Output 'not ok 1 - regression'; exit 7";
  writeProject({checks: [{name: "fixture", command, format: "tap"}]});
  expect((await box!.run(["run", "--continue", id], "continue\n", { QM_ANTHROPIC_BASE_URL: fake!.url })).code).toBe(0);
  expect((await status()).stdout).toContain("fixture: stale");
  expect((await box!.run(["verify", id])).code).toBe(2);
  expect(checkRuns().at(-1)).toMatchObject({command, exitCode: 7, tests: [{name: "regression", passed: false}]});
  expect((await status()).stdout).toContain("fixture: failed (new)");
});
