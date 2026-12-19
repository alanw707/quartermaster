import { expect, test } from "bun:test";
import type { SessionEvent } from "../src/record.ts";
import { definitionHash, fileStateOf, lastKnownHead } from "../src/checks/events.ts";
import { verdictView } from "../src/checks/view.ts";
import { verdict } from "../src/checks/verdict.ts";
import type { CheckConfig } from "../src/checks/config.ts";

/**
 * The verdict (milestone nine, ticket 02): a pure function of the record's
 * events, classing each check and saying whether the change is verified.
 */

const check = (name: string, required = true): CheckConfig => ({ name, command: `run ${name}`, required, timeoutSeconds: 600, format: "none" });
const HEAD = "a".repeat(40);

/** A record built up event by event, numbered as a record is. */
function record(checks: CheckConfig[], knownFailures: string[] = []) {
  const events: SessionEvent[] = [];
  const add = (type: string, fields: Record<string, unknown> = {}) => {
    events.push({ seq: events.length, time: new Date(0).toISOString(), type, ...fields });
  };
  add("session_start", { settings: { checks: { list: checks, baseline: true, tellModel: true, knownFailures } } });
  add("workspace", { cwd: "/w", git: { head: HEAD, branch: "main" }, dirty: [] });
  const state = () => fileStateOf(events, lastKnownHead(events));
  return {
    events,
    /** A check's run on the files as they are now. */
    run(name: string, fields: Record<string, unknown>) {
      add("check_run", { name, command: `run ${name}`, durationMs: 5, head: lastKnownHead(events), permission: { decision: "allowed", by: "level", how: "yolo" }, fileState: state(), ...fields });
    },
    change(path: string, after: string | null) {
      add("file_changed", { toolCallId: "t", path, before: null, after, by: "edit", stored: true });
    },
    add,
  };
}

test("historical marks use the checks from that turn even when a resume removes them", () => {
  const r = record([check("build")]);
  r.add("file_changed", { toolCallId: "first", logicalTurn: 1, path: "a", after: "hash" });
  r.add("file_changed", { toolCallId: "second", logicalTurn: 2, path: "b", after: "hash" });
  r.add("session_resumed", { checks: { list: [] } });
  r.add("file_changed", { toolCallId: "last", logicalTurn: 3, path: "c", after: "hash" });
  const turns = verdictView(r.events).turns;
  expect(turns[0]!.whyNot).toEqual(verdict(r.events.slice(0, 3)).whyNot);
  expect(turns[0]!.whyNot).not.toEqual(["no checks configured"]);
  expect(turns[1]!.whyNot).toEqual(["no checks configured"]);
  const without = verdictView(r.events, { checks: [] }).turns;
  expect(without.map(t => t.whyNot)).toEqual(Array(3).fill(["no checks configured"]));
  expect(without.map(t => t.toolCallIds)).toEqual([["first"], ["second"], ["last"]]);
});

const outcomes = (events: SessionEvent[]) => Object.fromEntries(verdict(events).checks.map((c) => [c.name, c.outcome]));

test("every outcome: pass, fail-new, fail-known, fail-preexisting, timeout, skipped, missing, stale", () => {
  const r = record([check("pass"), check("new"), check("known"), check("old"), check("slow"), check("never"), check("denied"), check("gone"), check("stale")], ["known"]);
  // The baseline, on the starting state.
  for (const name of ["pass", "new", "known", "stale"]) r.run(name, { exitCode: 0, baseline: true });
  r.run("old", { exitCode: 1, baseline: true });
  r.run("stale", { exitCode: 0 });
  r.change("src/a.ts", "1".repeat(64));
  r.run("pass", { exitCode: 0 });
  r.run("new", { exitCode: 2 });
  r.run("known", { exitCode: 1 });
  r.run("old", { exitCode: 1 });
  r.run("slow", { timedOut: true });
  r.run("denied", { skipped: "denied" });
  r.run("gone", { missing: true, exitCode: 1 });
  expect(outcomes(r.events)).toEqual({
    pass: "pass",
    new: "fail-new",
    known: "fail-known",
    old: "fail-preexisting",
    slow: "timeout",
    never: "skipped",
    denied: "skipped",
    gone: "missing",
    stale: "stale",
  });
  const found = verdict(r.events);
  expect(found.verified).toBe(false);
  expect(found.whyNot).toEqual([
    "new failed (new)",
    "old failed (already failing at start)",
    "slow timed out",
    "never not run",
    "denied not run",
    "gone command not found",
    "stale stale",
  ]);
  expect(found.checks.find((c) => c.name === "old")!.baseline).toMatchObject({ exitCode: 1, baseline: true });
});

test("a pass made stale by a later edit is stale, and the change is not verified until the check runs again", () => {
  const r = record([check("typecheck")]);
  r.run("typecheck", { exitCode: 0 });
  expect(verdict(r.events).verified).toBe(true);
  r.change("src/a.ts", "2".repeat(64));
  expect(verdict(r.events)).toMatchObject({ verified: false, whyNot: ["typecheck stale"] });
  r.run("typecheck", { exitCode: 0 });
  expect(verdict(r.events)).toMatchObject({ verified: true, whyNot: [] });
  // A move of HEAD (a commit, a checkout) is another state too.
  r.add("head_moved", { from: HEAD, to: "b".repeat(40), commits: [] });
  expect(outcomes(r.events)).toEqual({ typecheck: "stale" });
});

test("a failure already there at the start is pre-existing, never new; marked known, it no longer stops verified", () => {
  const r = record([check("tests")]);
  r.run("tests", { exitCode: 1, baseline: true });
  // The baseline alone is the latest result on the starting state.
  expect(outcomes(r.events)).toEqual({ tests: "fail-preexisting" });
  r.change("src/b.ts", "3".repeat(64));
  r.run("tests", { exitCode: 1 });
  expect(verdict(r.events)).toMatchObject({ verified: false, whyNot: ["tests failed (already failing at start)"] });
  expect(verdict(r.events, { knownFailures: ["tests"] })).toMatchObject({ verified: true, checks: [{ outcome: "fail-known" }] });
  // A check that passed at the start and fails now is a regression.
  const s = record([check("tests")]);
  s.run("tests", { exitCode: 0, baseline: true });
  s.change("src/b.ts", "3".repeat(64));
  s.run("tests", { exitCode: 1 });
  expect(outcomes(s.events)).toEqual({ tests: "fail-new" });
});

test("only required checks stop verified; no checks, or none required, is never verified", () => {
  const r = record([check("typecheck"), check("lint", false)]);
  r.run("typecheck", { exitCode: 0 });
  r.run("lint", { exitCode: 1 });
  expect(verdict(r.events)).toMatchObject({ verified: true, whyNot: [] });
  expect(verdict(record([]).events)).toMatchObject({ verified: false, whyNot: ["no checks configured"] });
  expect(verdict(record([check("lint", false)]).events)).toMatchObject({ verified: false, whyNot: ["no required checks"] });
});

test("the checks judged may be given in place of the recorded ones, and HEAD now in place of the last known", () => {
  const r = record([]);
  r.run("typecheck", { exitCode: 0, definitionHash: definitionHash(check("typecheck")) });
  expect(verdict(r.events, { checks: [check("typecheck")] }).verified).toBe(true);
  expect(verdict(r.events, { checks: [check("typecheck")], head: "c".repeat(40) }).checks[0]!.outcome).toBe("stale");
});

test("the file state: HEAD and the sorted paths with their content after their last change", () => {
  const ev = (type: string, fields: Record<string, unknown>, seq: number): SessionEvent => ({ seq, time: "", type, ...fields });
  const one = [ev("file_changed", { path: "b", after: "2" }, 0), ev("file_changed", { path: "a", after: "1" }, 1)];
  const other = [ev("file_changed", { path: "a", after: "1" }, 0), ev("file_changed", { path: "b", after: "2" }, 1)];
  expect(fileStateOf(one, HEAD)).toBe(fileStateOf(other, HEAD));
  expect(fileStateOf(one, HEAD)).not.toBe(fileStateOf(one, null));
  // Changed back and forth, a file's last content is what counts.
  const back = [...other, ev("file_changed", { path: "a", after: "9" }, 2), ev("file_changed", { path: "a", after: "1" }, 3)];
  expect(fileStateOf(back, HEAD)).toBe(fileStateOf(other, HEAD));
  expect(fileStateOf([ev("file_changed", { path: "a", after: null }, 0)], HEAD)).not.toBe(fileStateOf([], HEAD));
});

// Ticket 04: per test, with a parser's `tests` on each run.
const tests = (failing: string[], passing: string[] = []) => [...passing.map((name) => ({ name, passed: true })), ...failing.map((name) => ({ name, passed: false }))];

test("per test: a failing test is new, already failing at start, or known; the check takes the worst", () => {
  const r = record([check("tests")]);
  r.run("tests", { exitCode: 1, baseline: true, tests: tests(["math > old"], ["math > adds"]) });
  r.change("src/a.ts", "1".repeat(64));
  r.run("tests", { exitCode: 1, tests: tests(["math > old", "math > adds"]) });
  const found = verdict(r.events).checks[0]!;
  expect(found.outcome).toBe("fail-new");
  expect(found.tests).toEqual({ new: ["math > adds"], preexisting: ["math > old"], known: [] });

  // Only the test already failing at start: pre-existing, never a regression.
  r.run("tests", { exitCode: 1, tests: tests(["math > old"], ["math > adds"]) });
  expect(verdict(r.events).checks[0]).toMatchObject({ outcome: "fail-preexisting", tests: { new: [], preexisting: ["math > old"], known: [] } });
  expect(verdict(r.events).verified).toBe(false);
});

test("per test: knownFailures may name check:test; a check whose only failures are known is fail-known, and verified", () => {
  const r = record([check("tests")], ["tests:math > flaky"]);
  r.run("tests", { exitCode: 0, baseline: true, tests: tests([], ["math > flaky", "math > adds"]) });
  r.change("src/a.ts", "2".repeat(64));
  r.run("tests", { exitCode: 1, tests: tests(["math > flaky"], ["math > adds"]) });
  expect(verdict(r.events)).toMatchObject({ verified: true, checks: [{ outcome: "fail-known", tests: { new: [], preexisting: [], known: ["math > flaky"] } }] });
  // A new failure beside it is still new.
  r.run("tests", { exitCode: 1, tests: tests(["math > flaky", "math > adds"]) });
  expect(verdict(r.events)).toMatchObject({ verified: false, whyNot: ["tests failed (new)"], checks: [{ tests: { new: ["math > adds"], known: ["math > flaky"] } }] });
});

test("per test: a baseline that failed naming no tests leaves every failure pre-existing; a failure naming no test is judged by the check", () => {
  const r = record([check("tests"), check("build")]);
  r.run("tests", { exitCode: 1, baseline: true });
  r.run("build", { exitCode: 0, baseline: true });
  r.change("src/a.ts", "3".repeat(64));
  r.run("tests", { exitCode: 1, tests: tests(["a", "b"]) });
  r.run("build", { exitCode: 2, tests: [] });
  const [testsVerdict, build] = verdict(r.events).checks;
  expect(testsVerdict).toMatchObject({ outcome: "fail-preexisting", tests: { new: [], preexisting: ["a", "b"], known: [] } });
  expect(build!.outcome).toBe("fail-new");
  expect(build!.tests).toBeUndefined();
  // A pass carries no failing tests.
  r.run("tests", { exitCode: 0, tests: tests([], ["a", "b"]) });
  expect(verdict(r.events).checks[0]!.tests).toBeUndefined();
});

test("only applied restores change the state, including deletion and partial restores", () => {
  const r = record([check("lint")]);
  r.change("a", "new");
  r.run("lint", { exitCode: 0 });
  for (const result of ["changed", "skipped", "conflict", "applied"]) {
    r.add("restored", { files: [{ path: "a", result, after: result === "applied" ? "new" : null }] });
    expect(verdict(r.events).verified).toBe(true);
  }
  for (const after of ["partially restored", null]) {
    r.add("restored", { files: [{ path: "a", result: "applied", after }] });
    expect(verdict(r.events).checks[0]?.outcome).toBe("stale");
    r.run("lint", { exitCode: 0 });
    expect(verdict(r.events).verified).toBe(true);
  }
});

test("verification and baseline evidence belong to their effective definition, also after resume", () => {
  const original = check("lint");
  const r = record([original]);
  r.run("lint", { exitCode: 1, baseline: true, definitionHash: definitionHash(original) });
  r.run("lint", { exitCode: 0, definitionHash: definitionHash(original) });
  expect(verdict(r.events).verified).toBe(true);
  for (const changed of [{ command: "exit 7" }, { format: "bun" as const }, { timeoutSeconds: 20 },
    { visual: { kind: "visual" as const, url: "http://localhost", expectText: "Ready" } }]) {
    const result = verdict(r.events, { checks: [{ ...original, ...changed }] });
    expect(result.checks[0]?.outcome).toBe("stale");
    expect(result.checks[0]?.baseline).toBeUndefined();
    expect(result.checks[0]?.latest).toBeUndefined();
  }
  const next = { ...original, command: "exit 7" };
  r.add("session_resumed", { checks: { list: [next] } });
  expect(verdict(r.events).verified).toBe(false);
  r.run("lint", { exitCode: 7, command: next.command, definitionHash: definitionHash(next) });
  expect(verdict(r.events).checks[0]?.outcome).toBe("fail-new");
  r.add("session_resumed", { checks: { list: [original] } });
  expect(verdict(r.events).verified).toBe(false);
  const legacy = record([]);
  legacy.run("lint", { exitCode: 0 });
  expect(verdict(legacy.events, { checks: [original] }).verified).toBe(false);
});

test("only a matching pass covers ignored files; global approval state still changes", () => {
  const config = { ...check("types"), autoIgnore: ["ui/**/*.css", "README.md"] };
  const passed = { definitionHash: definitionHash(config), exitCode: 0 };
  const r = record([config]);
  r.run("types", passed);
  const initial = verdict(r.events);
  r.change("ui/nested/card.css", "a".repeat(64));
  r.change("README.md", null);
  expect(verdict(r.events).fileState).not.toBe(initial.fileState);
  expect(verdict(r.events).checks[0]).toMatchObject({ outcome: "pass", reused: true });
  expect(verdict(r.events, { head: "different" }).verified).toBe(false);
  expect(verdict(r.events, { checks: [{ ...config, autoIgnore: ["README.md"] }] }).verified).toBe(false);
  for (const event of [{ type: "restored" }, { type: "session_resumed" }, { type: "file_changed", path: "ui/../other.css", after: null },
    { type: "file_changed", path: "ui/card.css" }, { type: "file_changed", path: "src/file.ts", after: null }]) {
    expect(verdict([...r.events, { seq: r.events.length, time: "", ...event }]).verified).toBe(false);
  }
  r.run("types", { ...passed, exitCode: 1 });
  r.change("ui/style.css", null);
  expect(verdict(r.events).checks[0]?.outcome).toBe("stale");
});

test("automatic reuse fails closed across tracking gaps even if the final file hash matches", () => {
  const config = { ...check("types"), autoIgnore: ["ui/**/*.css"] };
  for (const barrier of ["restored", "session_resumed", "head_moved", "tool_call", "concurrentJob"]) {
    const r = record([config]);
    r.change("ui/style.css", "original");
    r.run("types", { definitionHash: definitionHash(config), exitCode: 0, concurrentJob: barrier === "concurrentJob" });
    if (barrier !== "concurrentJob") r.add(barrier, { name: "use_tool", inner: "shell" });
    r.change("ui/style.css", "temporary");
    r.change("ui/style.css", "original");
    expect(verdict(r.events).verified).toBe(false);
  }
});

test("each non-passing check names the changed turn its evidence is in: a failure the last before it ran, a stale result the first after (#110)", () => {
  const r = record([check("tests"), check("lint"), check("types"), check("fresh")]);
  for (const name of ["tests", "lint", "types", "fresh"]) r.run(name, { exitCode: 0, baseline: true });
  r.add("file_changed", { toolCallId: "one", logicalTurn: 1, path: "a", after: "1".repeat(64) });
  r.run("tests", { exitCode: 1 });
  r.run("lint", { exitCode: 0 });
  r.add("file_changed", { toolCallId: "two", logicalTurn: 2, path: "b", after: "2".repeat(64) });
  r.add("file_changed", { toolCallId: "three", logicalTurn: 3, path: "c", after: "3".repeat(64) });
  r.run("fresh", { exitCode: 0 });
  const byName = Object.fromEntries(verdictView(r.events).checks.map((c) => [c.name, c]));
  // Failed after turn 1's changes, and stale since turn 2's: the turn its result is about.
  expect(byName.tests!.outcome).toBe("stale");
  expect(byName.tests!.changesTurn).toBe(2);
  expect(byName.lint!.changesTurn).toBe(2);
  // Its only run is the baseline, before any change: made stale by turn 1.
  expect(byName.types!.outcome).toBe("stale");
  expect(byName.types!.changesTurn).toBe(1);
  // A current pass needs no evidence.
  expect(byName.fresh!.outcome).toBe("pass");
  expect(byName.fresh!.changesTurn).toBeUndefined();
  // A current failure: the last changed turn before it ran.
  r.run("tests", { exitCode: 1 });
  expect(verdictView(r.events).checks.find((c) => c.name === "tests")!.changesTurn).toBe(3);
});

test("a failure after a restore names no turn: the restored turn's diff is no longer what ran (#110)", () => {
  const r = record([check("tests")]);
  r.run("tests", { exitCode: 0, baseline: true });
  r.add("file_changed", { toolCallId: "one", logicalTurn: 1, path: "a", before: null, after: "1".repeat(64) });
  r.add("restored", { turn: 1, files: [{ path: "a", result: "applied", after: null }] });
  r.run("tests", { exitCode: 1 });
  const tests = verdictView(r.events).checks[0]!;
  expect(tests.outcome).toBe("fail-new");
  expect(tests.changesTurn).toBeUndefined();
  // A turn after the restore is named again.
  r.add("file_changed", { toolCallId: "two", logicalTurn: 2, path: "b", before: null, after: "2".repeat(64) });
  r.run("tests", { exitCode: 1 });
  expect(verdictView(r.events).checks[0]!.changesTurn).toBe(2);
});

test("a failure already there at start, known, or a missing command names no turn (#110)", () => {
  const r = record([check("old"), check("known"), check("gone"), check("new")], ["known"]);
  r.run("old", { exitCode: 1, baseline: true });
  for (const name of ["known", "new"]) r.run(name, { exitCode: 0, baseline: true });
  r.add("file_changed", { toolCallId: "one", logicalTurn: 1, path: "unrelated", before: null, after: "1".repeat(64) });
  r.run("old", { exitCode: 1 });
  r.run("known", { exitCode: 1 });
  r.run("gone", { missing: true, exitCode: 1 });
  r.run("new", { exitCode: 1 });
  const byName = Object.fromEntries(verdictView(r.events).checks.map((c) => [c.name, c]));
  expect([byName.old!.outcome, byName.known!.outcome, byName.gone!.outcome, byName.new!.outcome]).toEqual(["fail-preexisting", "fail-known", "missing", "fail-new"]);
  expect([byName.old!.changesTurn, byName.known!.changesTurn, byName.gone!.changesTurn]).toEqual([undefined, undefined, undefined]);
  expect(byName.new!.changesTurn).toBe(1);
});
