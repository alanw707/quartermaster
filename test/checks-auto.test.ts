import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCredential } from "../src/credentials.ts";
import type { RunnerEvent } from "../src/events.ts";
import { connect } from "../src/gateway.ts";
import { Session } from "../src/runner.ts";
import { noExtensions } from "../src/extensions.ts";
import { newSessionId, readEvents } from "../src/record.ts";
import { continueSession } from "../src/continue.ts";
import { cliText } from "../src/cli-output.ts";
import { exchange } from "../src/exchange.ts";
import { checksNoticeText, reportDueIn, reportedVerdict } from "../src/checks/notice.ts";
import { startFakeProvider, type FakeProvider } from "./fake-provider.ts";
import { checkRecords } from "./harness.ts";

/**
 * Auto-verify and telling the model (milestone nine, ticket 03): after a turn that recorded a
 * `file_changed`, the checks run before the turn ends; with `checks.tellModel` on, the verdict is
 * recorded as `checks_reported` and sent at the start of the next turn as a user message
 * `by: "quartermaster"`, `notice: "checks"`. Through the runner in-process over the fake provider;
 * every record passes the rebuild check (ADR-0013) in `afterEach`.
 */

let fake: FakeProvider;
let root: string;
let work: string;
const saved = { home: process.env.QM_HOME, base: process.env.QM_ANTHROPIC_BASE_URL };

beforeEach(() => {
  fake = startFakeProvider();
  root = mkdtempSync(join(tmpdir(), "qm-checks-auto-"));
  work = join(root, "work");
  mkdirSync(join(work, ".quartermaster"), { recursive: true });
  process.env.QM_HOME = join(root, "home");
  process.env.QM_ANTHROPIC_BASE_URL = fake.url;
  setCredential("anthropic", { kind: "api-key", key: "sk-ant-test-0000-not-a-real-key" });
});

afterEach(async () => {
  await fake.stop();
  process.env.QM_HOME = saved.home;
  process.env.QM_ANTHROPIC_BASE_URL = saved.base;
  if (saved.home === undefined) delete process.env.QM_HOME;
  if (saved.base === undefined) delete process.env.QM_ANTHROPIC_BASE_URL;
  try {
    const dir = join(root, "home", "sessions");
    checkRecords(existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => join(dir, f)) : []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** A check that fails, saying so, once `broken.txt` exists; and one that always passes. */
const STATUS = { name: "status", command: "if (Test-Path broken.txt) { Write-Output 'broken.txt is there'; exit 1 } else { exit 0 }" };
const FINE = { name: "fine", command: "exit 0" };

function writeConfig(checks: unknown) {
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks }));
}

async function session() {
  const events: RunnerEvent[] = [];
  const s = new Session({
    connection: await connect("anthropic", "claude-sonnet-4-5"),
    cwd: work,
    permissionLevel: "yolo",
    onEvent: (event) => events.push(event),
    extensions: noExtensions(newSessionId()),
  });
  return { s, events, record: () => readEvents(s.record.path) };
}

const call = (id: string, name: string, input: unknown) => ({ chunks: [], toolUse: { id, name, input } });
const textOfUser = (event: any) => event.message.content[0].text as string;
const sentText = (n: number) => JSON.stringify(fake.requests[n]!.json.messages);

test("a turn that changes files is followed by the checks; the verdict is sent at the next turn, by Quartermaster", async () => {
  writeConfig([STATUS, FINE]);
  fake.script(call("w1", "write", { path: "broken.txt", content: "oops\n" }), { chunks: ["Wrote it."] }, { chunks: ["I see."] });
  const { s, events, record } = await session();
  await s.turn("break it");

  // Within the turn: the baseline before it, then the checks after the change, before `turn_ended`.
  const order = events.filter((e) => ["turn_started", "checks_started", "checks_ended", "turn_ended"].includes(e.type));
  expect(order.map((e) => e.type)).toEqual(["checks_started", "checks_ended", "turn_started", "checks_started", "checks_ended", "turn_ended"]);
  expect(order[3]).toMatchObject({ names: ["status", "fine"], baseline: false, afterTurn: true });
  expect(order[1]).toMatchObject({ withinTurn: true });
  expect(order[4]).toMatchObject({ withinTurn: true, verified: false, whyNot: ["status failed (new)"] });
  const afterFirst = record();
  expect(afterFirst.filter((e) => e.type === "check_run" && !e.baseline).map((e) => [e.name, e.exitCode])).toEqual([["status", 1], ["fine", 0]]);
  // Nothing told yet: the model hears it at the next turn.
  expect(afterFirst.some((e) => e.type === "checks_reported")).toBe(false);
  expect(fake.requests).toHaveLength(2);

  await s.turn("what now?");
  s.end("user_exit");
  const recorded = record();
  const reported = recorded.find((e) => e.type === "checks_reported")!;
  expect(reported.verdict).toMatchObject({
    verified: false,
    whyNot: ["status failed (new)"],
    checks: [
      { name: "status", required: true, outcome: "fail-new", words: "status failed (new)", tail: "broken.txt is there" },
      { name: "fine", required: true, outcome: "pass", words: "fine passed" },
    ],
  });
  const text = [
    "Quartermaster ran the project's checks on the files as they are now: 1 of 2 pass (fine); not verified.",
    "- status failed (new)",
    "    broken.txt is there",
  ].join("\n");
  // Recorded at the turn's start, then the notice, then the developer's message.
  const at = recorded.indexOf(reported);
  expect(recorded[at + 1]).toMatchObject({ type: "user_message", by: "quartermaster", notice: "checks" });
  expect(textOfUser(recorded[at + 1])).toBe(text);
  expect(textOfUser(recorded[at + 2])).toBe("what now?");
  // Sent to the model in that order.
  const sent = sentText(2);
  expect(sent).toContain("broken.txt is there");
  expect(sent.indexOf("Quartermaster ran")).toBeLessThan(sent.indexOf("what now?"));
  // Told once: the second turn changed nothing, so no checks ran after it and nothing more is told.
  expect(recorded.filter((e) => e.type === "checks_reported")).toHaveLength(1);
  expect(recorded.filter((e) => e.type === "check_run")).toHaveLength(4);
  // On the stream after turn_started, and one line in `qm run`.
  const told = events.find((e) => e.type === "checks_reported")!;
  expect(told).toMatchObject({ text });
  expect(cliText(told)).toEqual({ out: "", err: "qm: Checks told to the model: not verified (status failed (new)).\n" });
  // The Exchange shows it as one quiet line, the notice folded under it, never as a message.
  const items = exchange(recorded);
  expect(items.filter((item) => item.kind === "checks_reported")).toMatchObject([{ text: "Checks told to the model: not verified (status failed (new))", notice: text, verified: false }]);
  expect(items.filter((item) => item.kind === "user").map((item) => (item as any).text)).toEqual(["break it", "what now?"]);
});

test("a turn that changes no files runs no checks, and nothing is told", async () => {
  writeConfig({ baseline: false, list: [STATUS] });
  fake.script({ chunks: ["Hello."] }, { chunks: ["Again."] });
  const { s, events, record } = await session();
  await s.turn("hi");
  await s.turn("again");
  s.end("user_exit");
  expect(events.some((e) => e.type === "checks_started")).toBe(false);
  expect(record().some((e) => e.type === "check_run" || e.type === "checks_reported")).toBe(false);
  expect(sentText(1)).not.toContain("Quartermaster ran");
});

test("with tellModel off the checks still run after the change, and the model is told nothing", async () => {
  writeConfig({ tellModel: false, baseline: false, list: [STATUS] });
  fake.script(call("w1", "write", { path: "broken.txt", content: "x\n" }), { chunks: ["Done."] }, { chunks: ["Ok."] });
  const { s, record } = await session();
  await s.turn("break it");
  await s.turn("next");
  s.end("user_exit");
  const recorded = record();
  expect(recorded.filter((e) => e.type === "check_run").map((e) => e.exitCode)).toEqual([1]);
  expect(recorded.some((e) => e.type === "checks_reported" || e.notice === "checks")).toBe(false);
  expect(sentText(2)).not.toContain("Quartermaster ran");
});

test("when every check passes the notice is one line; /verify's results are told too", async () => {
  writeConfig({ baseline: false, list: [FINE] });
  fake.script({ chunks: ["Hi."] }, { chunks: ["Good."] });
  const { s, record } = await session();
  await s.turn("hi");
  await s.runChecks();
  await s.turn("verified?");
  s.end("user_exit");
  const notice = record().find((e) => e.notice === "checks")!;
  expect(textOfUser(notice)).toBe("Quartermaster ran the project's checks on the files as they are now: all 1 pass; verified.");
});

test("results the model was never told are told at a continued session's first turn; the notice is rebuilt after", async () => {
  writeConfig([STATUS]);
  fake.script(
    call("w1", "write", { path: "broken.txt", content: "x\n" }),
    { chunks: ["Done."] },
    { chunks: ["Seen."] },
    { chunks: ["Still here."] },
  );
  const { s, record } = await session();
  await s.turn("break it");
  s.end("user_exit");
  expect(reportDueIn(record())).toBe(true);

  const continued = await continueSession(s.record.sessionId, { onEvent: () => {} });
  await continued.turn("back");
  continued.end("user_exit");
  const recorded = record();
  expect(reportDueIn(recorded)).toBe(false);
  const notice = recorded.find((e) => e.notice === "checks")!;
  expect(textOfUser(notice)).toContain("- status failed (new)");
  expect(sentText(2)).toContain("status failed (new)");

  // Continued again: the notice is part of the conversation rebuilt from the record, and not told twice.
  const again = await continueSession(s.record.sessionId, { onEvent: () => {} });
  await again.turn("and now");
  again.end("user_exit");
  const last = fake.requests[3]!.json.messages;
  expect(JSON.stringify(last).split("status failed (new)").length - 1).toBe(1);
  expect(readEvents(s.record.path).filter((e) => e.type === "checks_reported")).toHaveLength(1);
});

test("the notice: failing tests by class, the output's end otherwise, and a word about failures already there", () => {
  const text = checksNoticeText({
    verified: false,
    whyNot: ["tests failed (already failing at start)", "lint failed (new)"],
    checks: [
      { name: "typecheck", required: true, outcome: "pass", words: "typecheck passed" },
      { name: "tests", required: true, outcome: "fail-preexisting", words: "tests failed (already failing at start)", tail: "1 fail", tests: { new: [], preexisting: ["math > adds"], known: [] } },
      { name: "lint", required: false, outcome: "fail-new", words: "lint failed (new)", tail: "a\nb" },
    ],
  });
  expect(text).toBe(
    [
      "Quartermaster ran the project's checks on the files as they are now: 1 of 3 pass (typecheck); not verified.",
      "- tests failed (already failing at start)",
      "  failing tests, already failing at start: math > adds",
      "- lint failed (new) (not required)",
      "    a",
      "    b",
      "A failure already there when the session started was not caused by your changes.",
    ].join("\n"),
  );
  // A passing check carries no tail.
  const reported = reportedVerdict({ verified: true, whyNot: [], checks: [{ name: "x", command: "x", required: true, outcome: "pass", words: "x passed", latest: { tail: "ok" } as any }] });
  expect(reported.checks[0]).toEqual({ name: "x", required: true, outcome: "pass", words: "x passed" });
});

test("a check with a format records its tests, and the verdict and the notice name the failing ones, new apart from old", async () => {
  // TAP: "flaky" fails from the start; "adds" fails once broken.txt is there.
  writeConfig([
    {
      name: "tests",
      format: "tap",
      command: "Write-Output 'not ok 1 - flaky'; if (Test-Path broken.txt) { Write-Output 'not ok 2 - adds' } else { Write-Output 'ok 2 - adds' }; exit 1",
    },
  ]);
  fake.script(call("w1", "write", { path: "broken.txt", content: "x\n" }), { chunks: ["Done."] }, { chunks: ["Seen."] });
  const { s, events, record } = await session();
  await s.turn("break it");
  await s.turn("and?");
  s.end("user_exit");
  const recorded = record();
  const runs = recorded.filter((e) => e.type === "check_run");
  expect(runs.map((e) => e.tests)).toEqual([
    [{ name: "flaky", passed: false }, { name: "adds", passed: true }],
    [{ name: "flaky", passed: false }, { name: "adds", passed: false }],
  ]);
  const ended = events.filter((e) => e.type === "checks_ended").at(-1)!;
  expect(ended).toMatchObject({ verified: false, checks: [{ name: "tests", outcome: "fail-new", tests: { new: ["adds"], preexisting: ["flaky"], known: [] } }] });
  const notice = textOfUser(recorded.find((e) => e.notice === "checks"));
  expect(notice).toBe(
    [
      "Quartermaster ran the project's checks on the files as they are now: 0 of 1 pass; not verified.",
      "- tests failed (new)",
      "  failing tests, new: adds",
      "  failing tests, already failing at start: flaky",
      "A failure already there when the session started was not caused by your changes.",
    ].join("\n"),
  );
});

test("automatic checks reuse independent passes, but explicit Verify and stage checks still run", async () => {
  writeConfig([{ ...STATUS, autoIgnore: ["ui/**/*.css"] }, { ...FINE, autoIgnore: ["ui/**/*.css", "ui/**/*.tsx"] }]);
  mkdirSync(join(work, "ui"));
  fake.script(call("css", "write", { path: "ui/style.css", content: "body {}" }), { chunks: ["Styled."] },
    call("tsx", "write", { path: "ui/test.tsx", content: "export {};" }), { chunks: ["Typed."] });
  const { s, events, record } = await session();
  const ran = () => record().filter(e => e.type === "check_run").map(e => e.name);
  await s.turn("style");
  expect(ran()).toEqual(["status", "fine"]);
  expect(s.verdict().verified).toBe(true);
  expect(events.filter(e => e.type === "checks_started")).toHaveLength(1);
  await s.turn("edit component");
  expect(record().some(e => e.type === "checks_reported")).toBe(false);
  expect(ran()).toEqual(["status", "fine", "status"]);
  expect(s.verdict().verified).toBe(true);
  expect(checksNoticeText(reportedVerdict(s.verdict()))).toContain("previous pass reused: fine");
  await s.runChecks({ afterTurn: true, names: ["fine"] });
  await s.runChecks();
  expect(ran()).toEqual(["status", "fine", "status", "fine", "status", "fine"]);
  s.end("user_exit");
});

test("untracked shell edits followed by an excluded write still rerun the check", async () => {
  writeConfig([{ ...STATUS, autoIgnore: ["README.md"] }]);
  fake.script(call("shell", "shell", { command: "Set-Content broken.txt broken" }),
    call("write", "write", { path: "README.md", content: "documentation" }), { chunks: ["Done."] });
  const { s, record } = await session();
  await s.turn("change files");
  expect(record().filter(e => e.type === "check_run").map(e => e.exitCode)).toEqual([0, 1]);
  expect(s.verdict().verified).toBe(false);
  s.end("user_exit");
});

test("adaptive thinking raises only the correction turn and retains the chosen baseline", async () => {
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: [STATUS], thinking: "low", adaptiveThinking: true }));
  fake.script(call("w1", "write", { path: "broken.txt", content: "oops\n" }), { chunks: ["Wrote it."] }, { chunks: ["Checked."] }, { chunks: ["Done."] });
  const { s, record } = await session();
  await s.turn("break it");
  await s.turn("what now?");
  await s.turn("thanks");
  s.end("user_exit");
  const verdict = record().find(e => e.type === "checks_reported")!.verdict;
  expect(verdict).toMatchObject({ boost: { from: "low", to: "medium" } });
  const budgets = fake.requests.map(r => r.json.thinking.budget_tokens);
  expect(budgets[2]).toBeGreaterThan(budgets[1]);
  expect(budgets[3]).toBe(budgets[1]);
  expect(record().some(e => e.type === "model_changed")).toBe(false);
});

test("an unrelated passing subset does not repeat a boost for an earlier failure", async () => {
  writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: [STATUS, FINE], thinking: "low", adaptiveThinking: true }));
  fake.script(call("w1", "write", { path: "broken.txt", content: "oops" }), { chunks: ["Changed."] }, { chunks: ["Checked."] }, { chunks: ["Done."] });
  const { s, record } = await session();
  await s.turn("break it");
  await s.turn("inspect");
  await s.runChecks({ names: ["fine"] });
  await s.turn("now?");
  s.end("user_exit");
  const reports = record().filter(e => e.type === "checks_reported");
  expect(reports).toHaveLength(2);
  expect(reports[0]!.verdict).toHaveProperty("boost");
  expect(reports[1]!.verdict).not.toHaveProperty("boost");
});

for (const enabled of [true, false]) test("continuation keeps initial optimization opt-in: " + enabled, async () => {
  const configure = (on: boolean) => writeFileSync(join(work, ".quartermaster", "config.json"), JSON.stringify({ checks: [STATUS], thinking: "low", adaptiveThinking: on, tools: { interface: on ? "compact" : "default" } }));
  configure(enabled);
  fake.script(call("w1", "write", { path: "broken.txt", content: "oops" }), { chunks: ["Changed."] }, { chunks: ["Back."] });
  const { s, record } = await session();
  await s.turn("break it");
  s.end("user_exit");
  configure(!enabled);
  const continued = await continueSession(s.record.sessionId, { onEvent: () => {} });
  await continued.turn("back");
  continued.end("user_exit");
  expect(continued.settings.settings.tools.interface).toBe(enabled ? "compact" : "default");
  const report = record().find(e => e.type === "checks_reported")!;
  expect(Boolean((report.verdict as { boost?: unknown }).boost)).toBe(enabled);
});
