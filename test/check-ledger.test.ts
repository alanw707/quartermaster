import { expect, test } from "bun:test";
import type { SessionEvent } from "../src/record.ts";
import { definitionHash, fileStateOf, lastKnownHead } from "../src/checks/events.ts";
import { CheckLedger } from "../src/checks/ledger.ts";
import { verdictView } from "../src/checks/view.ts";
import { verdict } from "../src/checks/verdict.ts";
import type { CheckConfig } from "../src/checks/config.ts";

/**
 * The checks ledger (a running session's verdict without reading its record) judges exactly as the
 * record does: at every point of a long, mixed record, its verdict, view and file state equal theirs.
 */

const checks: CheckConfig[] = [
  { name: "build", command: "run build", required: true, timeoutSeconds: 600, format: "none" },
  { name: "docs", command: "run docs", required: true, timeoutSeconds: 600, format: "none", autoIgnore: ["docs/**/*.md"] },
  { name: "lint", command: "run lint", required: false, timeoutSeconds: 600, format: "none" },
];
const HEADS = ["a".repeat(40), "b".repeat(40)];

/** A deterministic pseudo-random sequence. */
function random(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

function longRecord(seed: number): SessionEvent[] {
  const next = random(seed);
  const pick = <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const events: SessionEvent[] = [];
  const add = (type: string, fields: Record<string, unknown> = {}) => events.push({ seq: events.length, time: new Date(events.length * 1000).toISOString(), type, ...fields });
  add("session_start", { settings: { checks: { list: checks, knownFailures: ["lint"] } }, systemPrompt: "x".repeat(1000) });
  add("workspace", { cwd: "/w", git: { head: HEADS[0], branch: "main" }, dirty: [] });
  let turn = 0;
  for (let i = 0; i < 400; i++) {
    const roll = next();
    const head = lastKnownHead(events);
    if (roll < 0.2) add(pick(["message", "request", "tool_result", "text_delta"]), { payload: "y".repeat(200) });
    else if (roll < 0.3) add("tool_call", { toolCallId: `c${i}`, name: pick(["shell", "edit", "use_tool"]), inner: pick([undefined, "job"]), arguments: { big: "z".repeat(500) } });
    else if (roll < 0.5) add("file_changed", { toolCallId: `c${i}`, path: pick(["a.ts", "b.ts", "docs/x.md", "docs/y.md"]), before: null, after: pick([null, "1".repeat(64), "2".repeat(64)]), by: pick(["edit", "write", "shell"]), stored: true, ...(next() < 0.5 ? { logicalTurn: turn + 1 } : {}) });
    else if (roll < 0.65) {
      const check = pick(checks);
      add("check_run", {
        name: check.name, command: check.command, durationMs: 10, head, permission: { decision: "allowed", by: "level", how: "yolo" },
        fileState: next() < 0.7 ? fileStateOf(events, head) : "stale", exitCode: pick([0, 0, 1]), ...(next() < 0.2 ? { baseline: true } : {}),
        ...(next() < 0.5 ? { definitionHash: "nope" } : {}),
      });
    } else if (roll < 0.72) {
      turn++;
      const legacy = next() < 0.5;
      add("turn_usage", legacy ? { turn } : { turn, logicalTurn: turn });
      // A fallback right after a turn's usage, or after something else in between.
      if (next() < 0.5) add(next() < 0.5 ? "model_changed" : "message", { reason: { kind: "fallback" } });
    } else if (roll < 0.75) add("model_changed", { reason: { kind: "fallback" } });
    else if (roll < 0.78) add("head_moved", { from: head, to: pick(HEADS), commits: [] });
    else if (roll < 0.8) add("restored", { files: [{ path: pick(["a.ts", "b.ts"]), result: pick(["applied", "conflict"]), after: pick([null, "3".repeat(64)]) }] });
    else if (roll < 0.82) add("browser_action", { screenshot: next() < 0.5 ? "f".repeat(64) : undefined, url: "http://x" });
    else if (roll < 0.83) add("session_resumed", { checks: { list: next() < 0.8 ? checks : [], knownFailures: [] } });
    else if (roll < 0.85) add("workflow_stage", { status: pick(["claimed", "started"]) });
    else add("tool_result", { message: { toolCallId: `c${i}`, content: "r".repeat(300) } });
  }
  return events;
}

test("at every point of a long mixed record the ledger judges as the record does", () => {
  for (const seed of [1, 7, 42]) {
    const events = longRecord(seed);
    const ledger = new CheckLedger();
    for (let i = 0; i < events.length; i++) {
      ledger.add(events[i]!);
      if (i % 7 !== 0 && i !== events.length - 1) continue;
      const prefix = events.slice(0, i + 1);
      for (const head of [HEADS[0]!, HEADS[1]!, null]) {
        expect(ledger.fileState(head)).toBe(fileStateOf(prefix, head));
        const options = { checks, knownFailures: ["lint"], head };
        expect(ledger.verdict(options)).toEqual(verdict(prefix, options));
        expect(ledger.view({}, ledger.verdict(options))).toEqual(verdictView(prefix, {}, verdict(prefix, options)));
      }
      expect(ledger.verdict()).toEqual(verdict(prefix));
    }
  }
});

/** Hand-made records for the cases a random one rarely hits. */
function made(build: (add: (type: string, fields?: Record<string, unknown>) => void, state: () => string) => void): SessionEvent[] {
  const events: SessionEvent[] = [];
  const add = (type: string, fields: Record<string, unknown> = {}) => void events.push({ seq: events.length, time: new Date(events.length).toISOString(), type, ...fields });
  add("session_start", { settings: { checks: { list: checks, knownFailures: [] } } });
  add("workspace", { cwd: "/w", git: { head: HEADS[0], branch: "main" }, dirty: [] });
  build(add, () => fileStateOf(events, HEADS[0]!));
  return events;
}

const judgedAlike = (events: SessionEvent[]) => {
  const ledger = new CheckLedger(events);
  const options = { checks, head: HEADS[0]! };
  expect(ledger.view({}, ledger.verdict(options))).toEqual(verdictView(events, {}, verdict(events, options)));
  return ledger.view({}, ledger.verdict(options));
};

test("a fallback after something else than a turn's usage is not taken for a split turn", () => {
  const events = made((add) => {
    add("file_changed", { toolCallId: "one", path: "a.ts", after: "1".repeat(64), by: "edit" });
    add("turn_usage", { turn: 1 });
    add("message", { text: "between" });
    add("model_changed", { reason: { kind: "fallback" } });
    add("file_changed", { toolCallId: "two", path: "a.ts", after: "2".repeat(64), by: "edit" });
    add("turn_usage", { turn: 2 });
    add("file_changed", { toolCallId: "three", logicalTurn: 2, path: "b.ts", after: "2".repeat(64), by: "edit" });
  });
  expect(judgedAlike(events).turns.map((turn) => turn.toolCallIds)).toEqual([["one"], ["two", "three"]]);
});

test("a shell call reached through use_tool keeps an autoIgnore pass from being reused", () => {
  const events = made((add, state) => {
    add("check_run", { name: "docs", command: "run docs", durationMs: 1, head: HEADS[0], permission: {}, fileState: state(), exitCode: 0, definitionHash: definitionHash(checks[1]!) });
    add("tool_call", { toolCallId: "t", name: "use_tool", inner: "shell", arguments: {} });
    add("file_changed", { toolCallId: "e", path: "docs/x.md", after: "1".repeat(64), by: "edit" });
  });
  expect(judgedAlike(events).checks.find((check) => check.name === "docs")!.outcome).toBe("stale");
});

test("seeded from a continued record and fed by the record's appends, it keeps only what the verdict reads", () => {
  const events = longRecord(3);
  const half = Math.floor(events.length / 2);
  const ledger = new CheckLedger(events.slice(0, half));
  const watchers: ((event: SessionEvent) => void)[] = [];
  ledger.follow({ watch: (listener) => (watchers.push(listener), () => {}) });
  const told: string[] = [];
  ledger.watch((event) => told.push(event.type));
  for (const event of events.slice(half)) for (const watcher of watchers) watcher(event);
  expect(ledger.verdict({ checks })).toEqual(verdict(events, { checks }));
  expect(ledger.events.length).toBeLessThan(events.length);
  expect(ledger.events.some((event) => event.type === "message" || event.type === "tool_result")).toBe(false);
  expect(told.length).toBeGreaterThan(0);
  expect(told.every((type) => ["file_changed", "restored", "check_run", "head_moved", "workspace", "session_resumed"].includes(type))).toBe(true);
});
