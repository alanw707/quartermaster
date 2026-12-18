import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOutputStore, sha256Of } from "../src/context/output-store.ts";
import { DEFAULT_PREVIEW_RULES, preview } from "../src/context/preview.ts";
import { replay } from "../src/context/replay.ts";
import { runsOnly, statusOf, SUMMARISER_NAMES, withSummarisers } from "../src/context/summarisers.ts";
import { loadSettings } from "../src/settings.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { sandbox, type Sandbox } from "./harness.ts";

// Milestone 7B, ticket 03: summarisers, preview rules that show the evidence in a command's output.
// The outputs under fixtures/outputs are real: each command was run through the shell tool and its
// result written as it came (commands.json names the command and its exit code).

const FIXTURES = join(import.meta.dir, "fixtures", "outputs");
const COMMANDS: Record<string, { command: string; exitCode: number }> = JSON.parse(readFileSync(join(FIXTURES, "commands.json"), "utf8"));
const fixture = (name: string) => readFileSync(join(FIXTURES, `${name}.txt`), "utf8");

let scratch: string;
let store: FileOutputStore;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "qm-summarisers-"));
  store = new FileOutputStore(join(scratch, "s.outputs"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** What the model is shown of a fixture's result under `rules`, run as its own command unless another is given. */
function show(name: string, rules: string[], options: { command?: string; toolName?: string; args?: unknown; text?: string; cap?: number } = {}) {
  const { command, exitCode } = COMMANDS[name] ?? { command: "", exitCode: 0 };
  const text = options.text ?? fixture(name);
  const result = preview(
    { content: [{ type: "text", text }], details: { exitCode }, isError: false },
    { toolName: options.toolName ?? "shell", args: options.args ?? { command: options.command ?? command }, cap: options.cap ?? 30_000, rules, store },
  );
  const details = result.details as { shown: { rule: string; path: string; chars: number }; summary?: Record<string, unknown> };
  return { text: (result.content[0] as { text: string }).text, rule: details.shown.rule, summary: details.summary, path: details.shown.path, full: text };
}

const failLines = (text: string) => text.split("\n").filter((line) => line.startsWith("(fail) "));

// ---------------------------------------------------------------- bun test

test("bun-test: a failing run shows the counts and every failing test with its error, and leaves the tests' logs out", () => {
  const shown = show("bun-test-fail-noisy", ["bun-test"]);
  expect(shown.rule).toBe("bun-test");
  expect(shown.full.length).toBe(10_584);
  expect(shown.text.length).toBeLessThan(shown.full.length / 4);
  expect(shown.text.startsWith("Exit code: 1\n\n 48 pass\n 1 skip\n 6 fail\n 52 expect() calls\nRan 55 tests across 3 files.")).toBe(true);
  // Every failure survives, with its error.
  expect(failLines(shown.full)).toHaveLength(6);
  expect(failLines(shown.text)).toEqual(failLines(shown.full));
  for (const evidence of ["Expected: -6", "Received: -5", "Received: NaN", "error: order 3 has a zero total", '-     "total": 29.97,', "SyntaxError: JSON Parse error: Expected '}'"]) {
    expect(shown.text).toContain(evidence);
  }
  // Where it failed: the line of the frame the caret points at, and the first of the stack.
  expect(shown.text).toContain("21 |     if (totalOf(order) === 0) throw new Error(`order ${order.id} has a zero total`);");
  expect(shown.text).toContain("at checkTotals (");
  expect(shown.text).not.toContain("18 | function checkTotals");
  expect(shown.text).not.toContain("[orders] loading order");
  expect(shown.text).toContain(`The whole output is in ${shown.path}: search it with grep, or read it.]`);
  expect(shown.text).toContain("[Summary of a bun test run: the counts, and each failing test with its error;");
  expect(shown.summary).toEqual({ kind: "bun-test", exitCode: 1, pass: 48, skip: 1, fail: 6, expects: 52, tests: 55, files: 3, failuresShown: 6 });
  expect(store.get(sha256Of(shown.full))).toBe(shown.full);
});

test("bun-test: a passing run becomes its counts", () => {
  const shown = show("bun-test-pass-noisy", ["bun-test"]);
  expect(shown.rule).toBe("bun-test");
  expect(shown.text.split("\n").length).toBeLessThanOrEqual(10);
  expect(shown.text).toContain(" 0 fail\n");
  expect(shown.text).toContain("Ran 51 tests across 3 files.");
  expect(shown.text).toContain("[Summary of a bun test run that passed: the counts;");
  expect(shown.full.length / shown.text.length).toBeGreaterThan(10);
});

test("bun-test: a short run is sent whole, as it already is a summary", () => {
  for (const name of ["bun-test-pass", "bun-test-fail", "bun-test-one-file"]) expect(show(name, ["bun-test"]).rule).toBe("whole");
});

test("bun-test: only for a bun test run it recognises; anything else passes to the next rule", () => {
  // Another command's output, though the call ran bun test.
  expect(show("tsc-many-errors", ["bun-test"], { command: "bun test" }).rule).toBe("whole");
  expect(show("repeated-lines", ["bun-test"], { command: "bun test" }).rule).toBe("whole");
  // A test run's output, from a command that is not only bun test: piped, or with another that prints.
  expect(show("bun-test-fail-noisy", ["bun-test"], { command: "npm test" }).rule).toBe("whole");
  expect(show("bun-test-fail-noisy", ["bun-test"], { command: "bun test | Select-Object -Last 40" }).rule).toBe("whole");
  expect(show("bun-test-fail-noisy", ["bun-test"], { command: "bun run typecheck; bun test" }).rule).toBe("whole");
  expect(show("bun-test-fail-noisy", ["bun-test"], { toolName: "read", args: { path: "log.txt" } }).rule).toBe("whole");
  // But a change of folder first, or the call made through the lookup, is the same run.
  expect(show("bun-test-fail-noisy", ["bun-test"], { command: "cd app && bun test 2>&1" }).rule).toBe("bun-test");
  expect(show("bun-test-fail-noisy", ["bun-test"], { toolName: "use_tool", args: { name: "shell", arguments: { command: "bun test" } } }).rule).toBe("bun-test");
});

test("bun-test: a failure whose error cannot be found is never summarised away", () => {
  const full = fixture("bun-test-fail-noisy");
  // The error of one failing test gone, as a cut log would have it: the counts still say six failed.
  const cut = full.replace(/error: order 3 has a zero total\n(?:\s+at .*\n)+/, "");
  expect(cut).not.toBe(full);
  expect(show("bun-test-fail-noisy", ["bun-test"], { text: cut }).rule).toBe("whole");
  // The counts announce more failures than the output shows.
  expect(show("bun-test-fail-noisy", ["bun-test"], { text: full.replace(" 6 fail\n", " 7 fail\n") }).rule).toBe("whole");
  // A failed run with no failing test (a file that would not load) is not one it knows.
  expect(show("bun-test-pass-noisy", ["bun-test"], { text: fixture("bun-test-pass-noisy").replace("Exit code: 0", "Exit code: 1") }).rule).toBe("whole");
});

// --------------------------------------------------------------------- tsc

test("tsc: the error count, the errors by file with line, column and code, capped, every file named", () => {
  const shown = show("tsc-many-errors", ["tsc"]);
  expect(shown.rule).toBe("tsc");
  expect(shown.text.length).toBeLessThan(shown.full.length / 3);
  expect(shown.text).toContain("64 type errors in 3 files.");
  expect(shown.text).toContain("src/many.ts: 60 errors\n  2:14 TS2322 Type 'string' is not assignable to type 'number'.");
  expect(shown.text).toContain("  [... 50 more errors in this file ...]");
  expect(shown.text).toContain("src/math.ts: 1 error\n  15:41 TS2552 Cannot find name 'hgh'. Did you mean 'high'?");
  expect(shown.text).toContain("src/strings.ts: 3 errors\n  10:60 TS2304 Cannot find name 'missing'.");
  expect(shown.text).toContain(`[Summary of a type check: the errors by file, at most 10 a file and 40 in all. The whole output is in ${shown.path}`);
  expect(shown.summary).toEqual({ kind: "tsc", exitCode: 1, errors: 64, files: 3, listed: 14 });
});

test("tsc: --pretty output loses its colours and code frames, and keeps every error", () => {
  const shown = show("tsc-errors-pretty", ["tsc"]);
  expect(shown.rule).toBe("tsc");
  expect(shown.text).not.toContain("\x1b[");
  expect(shown.text).not.toContain("~~~");
  expect(shown.text).toContain("4 type errors in 2 files.");
  for (const code of ["15:41 TS2552", "10:60 TS2304", "14:9 TS2322", "15:3 TS2322"]) expect(shown.text).toContain(code);
});

test("tsc: short outputs, a clean check included, are sent whole; output that is not a type check's passes", () => {
  expect(show("tsc-errors", ["tsc"]).rule).toBe("whole");
  expect(show("tsc-clean", ["tsc"]).rule).toBe("whole");
  expect(show("bun-test-fail-noisy", ["tsc"], { command: "bunx tsc --noEmit" }).rule).toBe("whole");
  expect(show("tsc-many-errors", ["tsc"], { command: "bunx tsc --noEmit --watch" }).rule).toBe("whole");
  expect(show("tsc-many-errors", ["tsc"], { command: "bun test" }).rule).toBe("whole");
  // A failed check whose errors are not there to show.
  expect(show("tsc-many-errors", ["tsc"], { text: "Exit code: 2\n\n" + "\n".repeat(400) }).rule).toBe("whole");
});

// -------------------------------------------------------------- git status

test("git-status: the branch, the counts by state and the paths, capped, without the hints", () => {
  const shown = show("git-status", ["git-status"]);
  expect(shown.rule).toBe("git-status");
  expect(shown.text.length).toBeLessThan(shown.full.length * 0.6);
  expect(shown.text).toContain("On branch master\nYour branch is ahead of 'origin/master' by 2 commits.\n");
  expect(shown.text).toContain("Staged: 1\n  A src/new.ts\n");
  expect(shown.text).toContain("Not staged: 34\n  M README.txt\n");
  expect(shown.text).toContain("  [... 19 more ...]");
  expect(shown.text).toContain("Untracked: 3\n  ?? notes.txt\n  ?? scratch.log\n  ?? tmp/\n");
  expect(shown.text).not.toContain("(use ");
  expect(shown.summary).toEqual({ kind: "git-status", staged: 1, unstaged: 34, untracked: 3 });

  const every = show("git-status-untracked", ["git-status"]);
  expect(every.summary).toEqual({ kind: "git-status", staged: 1, unstaged: 34, untracked: 15 });
});

test("git-status: the long form, the short form and porcelain are read alike", () => {
  const entries = (name: string) => {
    const lines = fixture(name).split("\n").slice(2);
    return statusOf(lines)!.entries.map((entry) => `${entry.state} ${entry.path}`).sort();
  };
  const long = entries("git-status");
  expect(long).toHaveLength(38);
  expect(entries("git-status-short")).toEqual(long);
  expect(entries("git-status-porcelain")).toEqual(long);
  expect(entries("git-status-sb")).toEqual(long);
  expect(statusOf(fixture("git-status-sb").split("\n").slice(2))!.branch).toEqual(["## master...origin/master [ahead 2]"]);
  // Short forms are compact already: under the cap of paths they are sent whole.
  expect(show("git-status-short", ["git-status"]).rule).toBe("whole");
});

test("git-status: output that is not git status's, or a failed command, passes", () => {
  expect(show("bun-test-fail-noisy", ["git-status"], { command: "git status" }).rule).toBe("whole");
  expect(show("git-status", ["git-status"], { command: "git diff" }).rule).toBe("whole");
  expect(show("git-status", ["git-status"], { text: fixture("git-status").replace("Exit code: 0", "Exit code: 128") }).rule).toBe("whole");
  expect(statusOf(["fatal: not a git repository (or any of the parent directories): .git"])).toBeUndefined();
});

// ----------------------------------------------------------------- install

test("install: what it did and its warnings; the package-by-package lines and progress go", () => {
  const shown = show("bun-install-many", ["install"]);
  expect(shown.rule).toBe("install");
  expect(shown.text).toContain("Exit code: 0\n\n84 packages installed [12.22s]\n");
  expect(shown.text.split("\n").filter((line) => line.startsWith("warn: deprecated"))).toHaveLength(3);
  expect(shown.text).not.toContain("+ chalk@5.3.0");
  expect(shown.text).not.toContain("Resolving dependencies");
  expect(shown.text).toContain("[Summary of an install that worked: 24 lines of progress, package names and advice left out. The whole output is in ");
  expect(shown.summary).toEqual({ kind: "install", exitCode: 0, installed: 84, packagesNamed: 20, warnings: 3, errors: 0 });
});

test("install: short outputs and failures under the threshold are sent whole; other output passes", () => {
  for (const name of ["bun-add", "bun-install", "bun-install-again", "bun-add-missing", "npm-install", "npm-ci", "npm-install-missing", "npm-install-many"]) {
    expect(show(name, ["install"]).rule).toBe("whole");
  }
  expect(show("git-status", ["install"], { command: "npm install" }).rule).toBe("whole");
  expect(show("bun-install-many", ["install"], { command: "bun run build" }).rule).toBe("whole");
  // A failed install with no error line to show.
  expect(show("bun-install-many", ["install"], { text: fixture("bun-install-many").replace("Exit code: 0", "Exit code: 1") }).rule).toBe("whole");
});

// ---------------------------------------------------------------- collapse

test("collapse: a run of identical lines becomes one with its count; the rest is kept", () => {
  const shown = show("repeated-lines", ["collapse"]);
  expect(shown.rule).toBe("collapse");
  expect(shown.text).toBe(
    "Exit code: 1\n\nwaiting for http://127.0.0.1:9/health ... [repeated 120 times]\ngave up after 120 tries\n\n[stderr]\nerror: the server never answered on port 9\n" +
      `\n[Repeated lines collapsed: 1 run of identical lines, 120 lines in all, each shown once with its count. The whole output is in ${shown.path}: search it with grep, or read it.]`,
  );
  expect(shown.summary).toEqual({ kind: "collapse", runs: 1, lines: 120 });
});

test("collapse: not for a read, not for blank lines, and only when it saves enough", () => {
  expect(show("repeated-lines", ["collapse"], { toolName: "read", args: { path: "log.txt" } }).rule).toBe("whole");
  expect(show("repeated-lines", ["collapse"], { toolName: "use_tool", args: { name: "read", arguments: { path: "log.txt" } } }).rule).toBe("whole");
  expect(show("tsc-many-errors", ["collapse"]).rule).toBe("whole");
  expect(show("repeated-lines", ["collapse"], { text: "a\n\n\n\n\n\nb\n".repeat(100) }).rule).toBe("whole");
  // Three identical lines save too little to be worth a notice.
  expect(show("repeated-lines", ["collapse"], { text: "x\nx\nx\n" }).rule).toBe("whole");
});

// ------------------------------------------------------------- switching

test("summarisers go after slice and before the rules that shorten what is left, in the order named", () => {
  expect(withSummarisers(DEFAULT_PREVIEW_RULES, [])).toEqual(["slice", "outline", "preview"]);
  expect(withSummarisers(DEFAULT_PREVIEW_RULES, ["tsc", "bun-test"])).toEqual(["slice", "tsc", "bun-test", "outline", "preview"]);
  expect(withSummarisers(["slice", "bun-test", "outline", "preview"], ["bun-test", "collapse"])).toEqual(["slice", "bun-test", "collapse", "outline", "preview"]);
  // A record from before there were any rules but the cap.
  expect(withSummarisers(["cap"], ["install"])).toEqual(["install", "cap"]);
  expect(SUMMARISER_NAMES).toEqual(["bun-test", "tsc", "git-status", "install", "collapse", "shell-preview"]);
});

test("a command counts only when it runs the one command and nothing else that prints", () => {
  const BUN = /(?:^|\s)bun\s+test(?:\s|$)/;
  expect(runsOnly("bun test", BUN)).toBe(true);
  expect(runsOnly("Set-Location app; bun test --timeout 60000 test/a.test.ts", BUN)).toBe(true);
  expect(runsOnly("$env:CI = '1'; bun test", BUN)).toBe(true);
  expect(runsOnly("bun test || echo failed", BUN)).toBe(false);
  expect(runsOnly("bun test a; bun test b", BUN)).toBe(false);
  expect(runsOnly("bun test | tail -5", BUN)).toBe(false);
});

let settingsHome: string;
beforeAll(() => (settingsHome = mkdtempSync(join(tmpdir(), "qm-summariser-settings-"))));
afterAll(() => rmSync(settingsHome, { recursive: true, force: true }));

test("the summarisers setting: none by default, and only summarisers' names", () => {
  const previous = process.env.QM_HOME;
  process.env.QM_HOME = settingsHome;
  try {
    expect(loadSettings().settings.summarisers).toEqual([]);
    writeFileSync(join(settingsHome, "config.json"), JSON.stringify({ summarisers: ["bun-test", "tsc"] }));
    expect(loadSettings().settings.summarisers).toEqual(["bun-test", "tsc"]);
    writeFileSync(join(settingsHome, "config.json"), JSON.stringify({ summarisers: ["preview"] }));
    expect(() => loadSettings()).toThrow('has a "summarisers" that is not a list of summariser names (bun-test, tsc, git-status, install, collapse, shell-preview)');
  } finally {
    if (previous === undefined) delete process.env.QM_HOME;
    else process.env.QM_HOME = previous;
  }
});

// ------------------------------------------------- a real session, replayed

const KEY = "sk-ant-test-0000-not-a-real-key";
const RUN = ["run", "--provider", "anthropic", "--model", "claude-sonnet-4-5", "--permissions", "yolo"];

/** A test file that logs a good deal and fails twice, as a real suite does. */
const ORDERS_TEST = `import { expect, test } from "bun:test";

function loadOrders() {
  const orders: { id: number; qty: number }[] = [];
  for (let id = 1; id <= 80; id++) {
    console.log(\`[orders] loading order \${id} from the fixture store\`);
    orders.push({ id, qty: id % 4 });
  }
  return orders;
}

test("every order has a quantity", () => {
  for (const order of loadOrders()) if (order.qty === 0) throw new Error(\`order \${order.id} has no quantity\`);
});

test("the first order is one of one", () => {
  expect(loadOrders()[0]).toEqual({ id: 1, qty: 2 });
});

test("orders load", () => {
  expect(loadOrders().length).toBe(80);
});
`;

/** The text of the first tool result the model was sent in a request. */
function firstToolResult(request: { json: any }): string {
  for (const message of request.json.messages) {
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block.type === "tool_result") return typeof block.content === "string" ? block.content : block.content.map((c: any) => c.text ?? "").join("");
    }
  }
  throw new Error("no tool result in the request");
}

/** A session in a new sandbox that runs the failing test file once; the sandbox, its session id and the fake provider. */
async function recordTestRun(config: object | undefined, command = "bun test ./orders.test.ts") {
  const fake = startFakeProvider();
  const box = sandbox();
  const env = { QM_ANTHROPIC_BASE_URL: fake.url };
  await box.run(["login", "anthropic"], KEY + "\n");
  if (config) writeFileSync(join(box.home, "config.json"), JSON.stringify(config));
  writeFileSync(join(box.work, "orders.test.ts"), ORDERS_TEST);
  fake.script({ chunks: [], toolUse: { name: "shell", input: { command } } }, { chunks: ["Two tests fail."] });
  const result = await box.run(RUN, "why do the tests fail?\n", env);
  if (result.code !== 0) throw new Error(`the session failed: ${result.stderr}`);
  const events = box.records()[0]! as any[];
  return { fake, box, events, sessionId: String(events.find((event) => event.type === "session_start").sessionId) };
}

test("Maximum sends a bounded shell preview with exact recovery lines and can reproduce it", async () => {
  const command = "bun -e \"for(let i=0;i<600;i++) console.log('matching line number '+i)\"";
  const { fake, box, events, sessionId } = await recordTestRun({ contextPolicy: "maximum" }, command);
  try {
    const { shown, summary } = events.find(e => e.type === "tool_result").message.details;
    const sent = firstToolResult(fake.requests[1]!);
    expect(shown.rule).toBe("shell-preview");
    expect(sent).toContain("matching line number 0");
    expect(sent).toContain("matching line number 599");
    expect(sent).not.toContain("matching line number 300");
    expect(sent).toContain(shown.path);
    const full = readFileSync(shown.path, "utf8");
    expect(full).toContain("matching line number 300");
    const lines = full.split("\n");
    expect(sent).toStartWith(lines.slice(0, summary.offset - 1).join("\n") + "\n");
    expect(sent).toEndWith(lines.slice(summary.offset - 1 + summary.omitted).join("\n"));
    expect(sent.length).toBeLessThan(full.length * 0.7);
    const outputs = new FileOutputStore(join(box.home, "sessions", sessionId + ".outputs"));
    expect(replay(events, outputs).verification).toEqual({ requestFailures: [], notReproduced: [], plan: { decisions: 0, reproduced: 0, mismatchBefore: null } });
  } finally {
    await fake.stop();
    box.cleanup();
  }
}, 30000);

test("shell previews skip diagnostics, explicit ranges, files and nonzero exits", () => {
  const chunk = "some command output\n".repeat(350);
  const text = "Exit code: 0\n\n" + chunk + chunk;
  const check = (options: Parameters<typeof show>[2]) => show("sample", ["shell-preview"], { text, command: "example", ...options }).rule;
  expect(check({})).toBe("shell-preview");
  expect(check({ toolName: "use_tool", args: { name: "shell", arguments: { command: "example" } } })).toBe("shell-preview");
  for (const middle of ["Assertion failed: missing", "FAIL src/foo.test.js", "Build FAILED.", "[stderr]", "warning: skipped", "error TS2304: missing", "(fail) expected true", "TypeError: cannot read", "[ERROR] file missing", "    at helper (src/test.ts:22:3)"]) {
    expect(check({ text: "Exit code: 0\n\n" + chunk + middle + "\n" + chunk })).toBe("whole");
  }
  const oversized = show("sample", ["shell-preview"], { command: "example", cap: 2000,
    text: "Exit code: 1\n\n" + chunk + "TypeError: failed lookup\n    at helper (src/test.ts:22:3)\n" + chunk });
  expect(oversized.text).toContain("TypeError: failed lookup");
  expect(oversized.text).toContain("at helper");
  expect(oversized.text).toContain(oversized.path);
  expect(oversized.text.length).toBeLessThanOrEqual(2000);
  expect(check({ text: text.replace("code: 0", "code: 1") })).toBe("whole");
  expect(check({ args: { command: "example", head: 1000 } })).toBe("whole");
  expect(check({ toolName: "read" })).toBe("whole");
});

test("a real session with the setting on: the model is sent the summary of a failing bun test, and the whole is stored", async () => {
  const { fake, box, events, sessionId } = await recordTestRun({ summarisers: ["bun-test"] });
  try {
    expect(events.find((event) => event.type === "session_start").previewRules).toEqual(["slice", "bun-test", "outline", "preview"]);
    const recorded = events.find((event) => event.type === "tool_result").message;
    expect(recorded.details.shown.rule).toBe("bun-test");
    expect(recorded.details.summary).toMatchObject({ kind: "bun-test", exitCode: 1, pass: 1, fail: 2, tests: 3, files: 1 });

    const sent = firstToolResult(fake.requests[1]!);
    expect(sent).toBe(recorded.content.map((c: any) => c.text).join(""));
    expect(sent.startsWith("Exit code: 1\n")).toBe(true);
    expect(sent).toContain("(fail) every order has a quantity");
    expect(sent).toContain("error: order 4 has no quantity");
    expect(sent).toContain("(fail) the first order is one of one");
    expect(sent).toContain('+   "qty": 1,');
    expect(sent).not.toContain("[orders] loading order");
    expect(sent).toContain(`The whole output is in ${recorded.details.shown.path}`);

    const whole = readFileSync(recorded.details.shown.path, "utf8");
    expect(whole).toContain("[orders] loading order 80 from the fixture store");
    expect(whole.length).toBe(recorded.details.shown.chars);
    expect(sent.length).toBeLessThan(whole.length / 3);

    // Replayed with it off, the session sends more, and still verifies.
    const off = await box.run(["replay", sessionId, "--off", "bun-test"]);
    expect(off.code).toBe(0);
    expect(off.stdout).toMatch(/replayed rules \(slice, outline, preview\): ≈ [\d.k]+ tokens, \+/);
    expect(off.stdout).toContain("Verified: every request rebuilds byte for byte from the record, and the recorded rules reproduce every stored tool result.");
  } finally {
    await fake.stop();
    box.cleanup();
  }
}, 60_000);

test("a session recorded without summarisers, replayed with bun-test on, sends fewer tokens and still verifies", async () => {
  const { fake, box, events, sessionId } = await recordTestRun(undefined);
  try {
    expect(events.find((event) => event.type === "session_start").previewRules).toEqual(["slice", "outline", "preview"]);
    expect(events.find((event) => event.type === "tool_result").message.details.shown.rule).toBe("whole");

    const outputs = new FileOutputStore(join(box.home, "sessions", `${sessionId}.outputs`));
    const recorded = replay(events, outputs);
    const on = replay(events, outputs, { preview: withSummarisers(recorded.recordedRules, ["bun-test"]) });
    expect(on.rules).toEqual(["slice", "bun-test", "outline", "preview"]);
    expect(on.total.tokens).toBeLessThan(on.total.recordedTokens);
    expect(on.verification).toEqual({ requestFailures: [], notReproduced: [] });

    const result = await box.run(["replay", sessionId, "--on", "bun-test"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/replayed rules \(slice, bun-test, outline, preview\): ≈ [\d.k]+ tokens, -[\d.k]+ \(-\d+%\)/);
    expect(result.stdout).toContain("Verified: every request rebuilds byte for byte from the record, and the recorded rules reproduce every stored tool result.");

    expect((await box.run(["replay", sessionId, "--on", "preview"])).stderr).toContain('--on adds a summariser, and "preview" is not one');
    expect((await box.run(["replay", sessionId, "--on", "tsc", "--only", "preview"])).stderr).toContain("not both");
  } finally {
    await fake.stop();
    box.cleanup();
  }
}, 60_000);

test("bun-test: a final recap may repeat the exact failures, but cannot introduce or replace evidence", () => {
  const log = fixture("bun-test-fail-noisy");
  const names = failLines(log);
  const recap = (lines: string[]) => log.replace(" 48 pass", "6 tests failed:\n" + lines.join("\n") + "\n\n 48 pass");
  const shown = show("bun-test-fail-noisy", ["bun-test"], { text: recap(names) });
  expect(shown.rule).toBe("bun-test");
  expect(failLines(shown.text)).toEqual(names);
  expect(shown.text).toContain("Expected: -6");
  for (const lines of [names.slice(1), [...names.slice(1), "(fail) new failure"], [...names, ...names]]) {
    expect(show("bun-test-fail-noisy", ["bun-test"], { text: recap(lines) }).rule).toBe("whole");
  }
});

test("context profiles record effective previews and preserve explicit settings and provider choice", async () => {
  for (const config of [
    { contextPolicy: "full", summarisers: ["bun-test"], masking: { on: true } },
    { contextPolicy: "maximum" },
    { contextPolicy: "maximum", summarisers: [], masking: { on: false } },
  ]) {
    const { fake, box, events } = await recordTestRun(config);
    try {
      const start = events.find(e => e.type === "session_start");
      expect(start.contextPolicy).toBe(config.contextPolicy);
      expect(start.provider).toBe("anthropic");
      const preview = events.find(e => e.type === "tool_result").message.details.shown;
      if (!config.masking) {
        expect(start.masking).toBeDefined();
        expect(preview.rule).toBe("bun-test");
      } else {
        expect(start.masking).toBeUndefined();
        expect(start.previewRules).toEqual(config.contextPolicy === "full" ? ["cap"] : ["slice", "outline", "preview"]);
        expect(preview.rule).toBe("whole");
      }
    } finally {
      await fake.stop();
      box.cleanup();
    }
  }
}, 60000);

test("adaptive bounds broad reads and searches but preserves chosen ranges", () => {
  const text = Array.from({ length: 1000 }, (_, i) => "export function named" + i + "() {}").join("\n");
  const run = (toolName: string, args: object) => show("sample", ["adaptive"], { text, toolName, args, cap: 30000 });
  const whole = run("read", { path: "test.ts" });
  expect(whole.text).toContain("[Outline");
  expect(whole.text.length).toBeLessThan(17000);
  expect(run("read", { path: "test.ts", offset: 2, limit: 1000 }).text).toBe(text);
  const matches = run("grep", { pattern: "named" });
  expect(matches.text.length).toBeLessThan(7000);
  expect(matches.text).toContain(matches.path);
  const report = "Exit code: 0\n\n" + "progress record\n".repeat(1000);
  const size = (command: string) => show("sample", ["shell-preview"], { text: report, command }).text.length;
  expect(size("bun test")).toBeGreaterThan(size("bun run build"));
  expect(size("bun run build")).toBeGreaterThan(size("git log"));
});
