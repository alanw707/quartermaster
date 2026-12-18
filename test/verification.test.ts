import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { connect } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents, type SessionEvent } from "../src/record.ts";
import { cliText } from "../src/cli-output.ts";
import { verdict } from "../src/checks/verdict.ts";
import { isCheckRun } from "../src/checks/events.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

/**
 * Milestone nine's done-when test (ticket 06; stories 4, 5, 6; ADR-0022), end to end through a real
 * session over the fake provider, in a temporary git repository whose check is a real `bun test`
 * suite read per test (`format: "bun"`):
 *
 * 1. A pre-existing failure: the repository starts with one failing test; the baseline records it; the
 *    session edits an unrelated file; the check after the turn reports it as already failing, not new.
 * 2. A regression, through the real `qm run`: the session breaks a passing test; the verdict says
 *    fail-new naming it, not verified, and the model is told at its next turn.
 * 3. An edit after a passing check: verified, then an edit makes the pass stale (not verified) until
 *    the checks run again after that turn, on their own, and pass.
 *
 * Each is checked in the record, the verdict, the notice and the lines `qm run` prints. The sandbox's
 * cleanup runs the rebuild check (ADR-0013) over every record.
 */

const KEY = "sk-ant-test-0000-not-a-real-key";
const TESTS = { name: "tests", command: "bun test", format: "bun" };
const LEGACY = "legacy > parses dates";
const ADDS = "math > adds";
const MULTIPLIES = "math > multiplies";
const baselineTests = [{ name: LEGACY, passed: false }, { name: ADDS, passed: true }, { name: MULTIPLIES, passed: true }];
const ordered = (tests: readonly {name: string; passed: boolean}[] | undefined) => [...(tests ?? [])].sort((a, b) => a.name.localeCompare(b.name));

let fake: FakeProvider;
let box: Sandbox;
// Bun prints only failing tests when CLAUDECODE is set (run from Claude Code): the suite reads passing tests too.
const saved = { home: process.env.QM_HOME, agents: process.env.QM_AGENTS_HOME, base: process.env.QM_ANTHROPIC_BASE_URL, claude: process.env.CLAUDECODE };

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const MATH = "export const add = (a: number, b: number) => a + b;\nexport const mul = (a: number, b: number) => a * b;\n";
const MATH_TEST = [
  'import { describe, expect, test } from "bun:test";',
  'import { add, mul } from "./math.ts";',
  'describe("math", () => {',
  '  test("adds", () => expect(add(2, 3)).toBe(5));',
  '  test("multiplies", () => expect(mul(2, 3)).toBe(6));',
  "});",
  "",
].join("\n");
/** A test failing before the session starts. */
const LEGACY_TEST = [
  'import { describe, expect, test } from "bun:test";',
  'describe("legacy", () => {',
  '  test("parses dates", () => expect(new Date("2020-01-02").getUTCDate()).toBe(3));',
  "});",
  "",
].join("\n");

/** A git repository with the math suite, and the legacy failing test when asked; its one check is `bun test`. */
function makeRepo(withFailure: boolean) {
  git(box.work, "init", "-q", "-b", "main");
  git(box.work, "config", "core.autocrlf", "false");
  mkdirSync(join(box.work, ".quartermaster"), { recursive: true });
  writeFileSync(join(box.work, ".quartermaster", "config.json"), JSON.stringify({ checks: [TESTS] }));
  writeFileSync(join(box.work, "math.ts"), MATH);
  writeFileSync(join(box.work, "math.test.ts"), MATH_TEST);
  if (withFailure) writeFileSync(join(box.work, "legacy.test.ts"), LEGACY_TEST);
  writeFileSync(join(box.work, "NOTES.md"), "# Notes\n");
  git(box.work, "add", "-A");
  git(box.work, "commit", "-q", "-m", "first");
}

beforeEach(() => {
  fake = startFakeProvider();
  box = sandbox();
  process.env.QM_HOME = box.home;
  process.env.QM_AGENTS_HOME = box.agents;
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  delete process.env.CLAUDECODE;
  setCredential("anthropic", { kind: "api-key", key: KEY });
});

afterEach(async () => {
  fake.release();
  await fake.stop();
  for (const [name, value] of [["QM_HOME", saved.home], ["QM_AGENTS_HOME", saved.agents], ["QM_ANTHROPIC_BASE_URL", saved.base], ["CLAUDECODE", saved.claude]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  box.cleanup();
});

async function session() {
  const events: RunnerEvent[] = [];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: box.work,
    permissionLevel: "yolo",
    onEvent: (event) => events.push(event),
    extensions: noExtensions(newSessionId()),
  });
  return { s, events, record: () => readEvents(s.record.path) };
}

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const textOfUser = (event: any) => event.message.content[0].text as string;
const runsOf = (events: readonly SessionEvent[]) => events.filter(isCheckRun);
/** What `qm run` prints for the events, stdout and stderr together. */
const printed = (events: readonly RunnerEvent[]) =>
  events
    .map((event) => {
      const { out, err } = cliText(event);
      return out + err;
    })
    .join("");

test("a failure already there at the start is reported as already failing, never as the session's", async () => {
  makeRepo(true);
  fake.script(
    call("r1", "read", { path: "NOTES.md" }),
    call("e1", "edit", { path: "NOTES.md", oldText: "# Notes\n", newText: "# Notes\n\nNothing to do with the tests.\n" }),
    { chunks: ["Noted."] },
    { chunks: ["I see."] },
  );
  const { s, events, record } = await session();
  await s.turn("add a line to the notes");

  // The record: the baseline names the failing test; the run after the turn names it again, on the new state.
  const runs = runsOf(record());
  expect(runs.map((run) => [run.baseline === true, run.exitCode, ordered(run.tests)])).toEqual([
    [true, 1, baselineTests],
    [false, 1, baselineTests],
  ]);
  expect(runs[0]!.command).toBe("bun test");
  expect(runs[1]!.fileState).not.toBe(runs[0]!.fileState);
  expect(record().some((e) => e.type === "file_changed" && e.path === "NOTES.md")).toBe(true);

  // The verdict: already failing at start, not new, and so not verified.
  const found = s.verdict();
  expect(found).toMatchObject({ verified: false, whyNot: ["tests failed (already failing at start)"] });
  expect(found.checks[0]).toMatchObject({ outcome: "fail-preexisting", tests: { new: [], preexisting: [LEGACY], known: [] } });
  expect(found.fileState).toBe(runs[1]!.fileState);
  // The same, judged from the record alone.
  expect(verdict(record()).checks[0]!.outcome).toBe("fail-preexisting");

  // `qm run`'s lines for the turn's events.
  const lines = printed(events);
  expect(lines).toContain("qm: baseline check tests: failed, exit 1 (");
  expect(lines).toContain("qm: check tests: failed, exit 1 (");
  expect(lines).toContain("qm: not verified: tests failed (already failing at start).\n");
  expect(lines).not.toContain("(new)");

  // The notice at the next turn: the failing test as already failing, and that the session did not cause it.
  await s.turn("anything else?");
  s.end("user_exit");
  const recorded = record();
  const reported = recorded.find((e) => e.type === "checks_reported")!;
  expect(reported.verdict).toMatchObject({ verified: false, checks: [{ name: "tests", outcome: "fail-preexisting", tests: { new: [], preexisting: [LEGACY] } }] });
  const notice = textOfUser(recorded.find((e) => e.notice === "checks"));
  expect(notice).toStartWith("Quartermaster ran the project's checks on the files as they are now: 0 of 1 pass; not verified.\n- tests failed (already failing at start)\n");
  expect(notice).toContain(`  failing tests, already failing at start: ${LEGACY}\n`);
  expect(notice).not.toContain("failing tests, new");
  expect(notice).toEndWith("A failure already there when the session started was not caused by your changes.");
  expect(JSON.stringify(fake.requests[3]!.json.messages)).toContain("was not caused by your changes");
}, 60_000);

test("a regression through `qm run`: the broken test is named as new, not verified, and the model is told at its next turn", async () => {
  makeRepo(true);
  fake.script(
    call("r1", "read", { path: "math.ts" }),
    call("e1", "edit", { path: "math.ts", oldText: "a + b", newText: "a - b" }),
    { chunks: ["Changed add."] },
    { chunks: ["I will fix it."] },
  );
  const result = await box.run(["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"], "change add\nwhat now?\n", {
    QM_ANTHROPIC_BASE_URL: fake.url,
    QM_RETRY_BASE_MS: "0",
  });
  expect(result.code).toBe(0);
  expect(readFileSync(join(box.work, "math.ts"), "utf8")).toContain("a - b");

  // The record: the baseline names the legacy failure; after the turn, `math > adds` fails too.
  const [recorded] = box.records();
  expect(recorded).toBeDefined();
  const runs = runsOf(recorded!);
  expect(runs.map((run) => [run.baseline === true, run.exitCode])).toEqual([
    [true, 1],
    [false, 1],
  ]);
  expect(ordered(runs[0]!.tests)).toEqual(baselineTests);
  expect(ordered(runs[1]!.tests)).toEqual([
    { name: LEGACY, passed: false },
    { name: ADDS, passed: false },
    { name: MULTIPLIES, passed: true },
  ]);
  expect(runs[1]!.tail).toContain(`(fail) ${ADDS}`);

  // The verdict, judged from the record: fail-new naming the broken test, the old failure apart.
  const found = verdict(recorded!);
  expect(found).toMatchObject({ verified: false, whyNot: ["tests failed (new)"] });
  expect(found.checks[0]).toMatchObject({ outcome: "fail-new", tests: { new: [ADDS], preexisting: [LEGACY], known: [] } });
  expect(found.fileState).toBe(runs[1]!.fileState);

  // Told at the next turn: recorded, then the notice by Quartermaster, then the developer's message, and sent so.
  const reported = recorded!.find((e) => e.type === "checks_reported")!;
  expect(reported.verdict).toMatchObject({ verified: false, whyNot: ["tests failed (new)"], checks: [{ outcome: "fail-new", tests: { new: [ADDS], preexisting: [LEGACY] } }] });
  const at = recorded!.indexOf(reported);
  expect(recorded![at + 1]).toMatchObject({ type: "user_message", by: "quartermaster", notice: "checks" });
  const notice = textOfUser(recorded![at + 1]);
  expect(notice).toStartWith("Quartermaster ran the project's checks on the files as they are now: 0 of 1 pass; not verified.\n- tests failed (new)\n");
  expect(notice).toContain(`  failing tests, new: ${ADDS}\n`);
  expect(notice).toContain(`  failing tests, already failing at start: ${LEGACY}\n`);
  expect(textOfUser(recorded![at + 2])).toBe("what now?");
  const sent = JSON.stringify(fake.requests[3]!.json.messages);
  expect(sent).toContain(`failing tests, new: ${ADDS}`);
  expect(sent.indexOf("Quartermaster ran")).toBeLessThan(sent.indexOf("what now?"));

  // What `qm run` printed.
  expect(result.stderr).toContain("qm: baseline check tests: failed, exit 1 (");
  expect(result.stderr).toContain("qm: not verified: tests failed (new).\n");
  expect(result.stderr).toContain("qm: Checks told to the model: not verified (tests failed (new)).\n");
}, 60_000);

test("an edit after a passing check makes the pass stale: not verified until the checks run again after that turn and pass", async () => {
  makeRepo(false);
  fake.script(
    // Turn 1: a harmless edit; the checks after it pass.
    call("r1", "read", { path: "math.ts" }),
    call("e1", "edit", { path: "math.ts", oldText: "a + b;", newText: "a + b; // sums" }),
    { chunks: ["Commented."] },
    // Turn 2 (after the notice): another edit; the reply after it is held, so the verdict is read between the edit and the checks.
    call("e2", "edit", { path: "math.ts", oldText: "a * b;", newText: "a * b; // products" }),
    { chunks: ["Commented again."], holdLast: true },
    // Turn 3: told the result.
    { chunks: ["Good."] },
  );
  const { s, events, record } = await session();
  await s.turn("comment add");

  // Verified after turn 1.
  const first = s.verdict();
  expect(first).toMatchObject({ verified: true, whyNot: [] });
  expect(first.checks[0]).toMatchObject({ outcome: "pass", words: "tests passed" });
  const passing = runsOf(record()).at(-1)!;
  expect(passing).toMatchObject({ exitCode: 0 });
  expect(passing.baseline).toBeUndefined();
  expect(printed(events)).toContain("qm: verified.\n");

  // Turn 2 edits math.ts again: while its reply is held, the pass is stale and the change not verified.
  const second = s.turn("comment mul");
  for (const deadline = Date.now() + 15_000; fake.requests.length < 5 && Date.now() < deadline; ) await Bun.sleep(20);
  expect(fake.requests).toHaveLength(5);
  const midway = record();
  expect(midway.filter((e) => e.type === "file_changed" && e.path === "math.ts")).toHaveLength(2);
  const stale = s.verdict();
  expect(stale).toMatchObject({ verified: false, whyNot: ["tests stale"] });
  expect(stale.checks[0]).toMatchObject({ outcome: "stale", words: "tests stale", latest: { exitCode: 0 } });
  expect(stale.fileState).not.toBe(passing.fileState);
  expect(verdict(midway)).toMatchObject({ verified: false, whyNot: ["tests stale"] });
  const runsMidway = runsOf(midway).length;

  // The turn ends: the checks run again on their own, on the new state, and pass: verified again.
  const before = events.length;
  fake.release();
  await second;
  expect(runsOf(record())).toHaveLength(runsMidway + 1);
  const rerun = runsOf(record()).at(-1)!;
  expect(rerun).toMatchObject({ exitCode: 0 });
  expect(rerun.fileState).toBe(stale.fileState);
  const after = s.verdict();
  expect(after).toMatchObject({ verified: true, whyNot: [] });
  expect(after.checks[0]!.outcome).toBe("pass");
  const turnTwo = events.slice(before);
  expect(turnTwo.find((e) => e.type === "checks_started")).toMatchObject({ afterTurn: true });
  expect(printed(turnTwo)).toContain("qm: verified.\n");

  // Told at the next turn in one line each time.
  await s.turn("verified?");
  s.end("user_exit");
  const recorded = record();
  const notices = recorded.filter((e) => e.notice === "checks").map(textOfUser);
  expect(notices).toEqual([
    "Quartermaster ran the project's checks on the files as they are now: all 1 pass; verified.",
    "Quartermaster ran the project's checks on the files as they are now: all 1 pass; verified.",
  ]);
  expect(runsOf(recorded).map((run) => [run.baseline === true, run.exitCode])).toEqual([
    [true, 0],
    [false, 0],
    [false, 0],
  ]);
}, 60_000);
