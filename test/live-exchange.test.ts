import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exchange } from "../src/exchange.ts";
import { readEvents, SessionRecord } from "../src/record.ts";
import { LiveExchange } from "../src/serve/live-exchange.ts";

/**
 * A running session's exchange kept in memory (live-exchange.ts) is always the
 * exchange of its record as it stands, however the appends fall around the
 * first snapshot.
 */

let home: string;
const saved = process.env.QM_HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "qm-live-exchange-"));
  process.env.QM_HOME = home;
});
afterEach(() => {
  if (saved === undefined) delete process.env.QM_HOME;
  else process.env.QM_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

const skillPath = "C:/project/.agents/skills/review/SKILL.md";
const user = (text: string, extra: Record<string, unknown> = {}) => ["user_message", { message: { role: "user", content: [{ type: "text", text }] }, ...extra }] as const;

/** A record's events in order: what depends on earlier events comes after them. */
const script: (readonly [string, Record<string, unknown>])[] = [
  ["session_start", { sessionId: "s1", cwd: "C:/project", provider: "anthropic", model: "m", skills: [{ name: "review", path: skillPath }] }],
  ["started_from", { sessionId: "s0", text: "## Goal\nCarry on" }],
  user("## Goal\nCarry on"),
  ["assistant_message", { message: { role: "assistant", content: [{ type: "text", text: "Reading." }], stopReason: "toolUse" } }],
  ["tool_call", { toolCallId: "c1", name: "use_tool", inner: "grep", arguments: { name: "grep", arguments: { pattern: "x" } } }],
  ["tool_result", { message: { role: "toolResult", toolCallId: "c1", toolName: "use_tool", content: [{ type: "text", text: "found" }], isError: false } }],
  ["tool_call", { toolCallId: "c2", name: "read", arguments: { path: skillPath } }],
  ["tool_result", { message: { role: "toolResult", toolCallId: "c2", toolName: "read", content: [{ type: "text", text: "skill" }], isError: false } }],
  ["request", { index: 1, body: "x" }],
  user("a later message"),
  user("from memory", { by: "memory", memories: [] }),
  ["browser_action", { action: "screenshot", screenshot: { ref: "a".repeat(64) } }],
  ["warning", { kind: "turn_cost", turn: 1, text: "costly" }],
  ["session_end", { reason: "user_exit" }],
];

for (let at = 0; at <= script.length; at++) {
  test(`a snapshot first taken after ${at} events, then folded, matches the record's exchange`, () => {
    const record = new SessionRecord("s1");
    const live = new LiveExchange(record.path, (listener) => record.watch(listener));
    const append = ([type, fields]: readonly [string, Record<string, unknown>]) => record.append(type, fields);
    script.slice(0, at).forEach(append);
    if (at > 0) expect(live.snapshot()).toEqual(exchange(readEvents(record.path)));
    script.slice(at).forEach(append);
    expect(live.snapshot()).toEqual(exchange(readEvents(record.path)));
  });
}

test("a snapshot does not change with later appends", () => {
  const record = new SessionRecord("s1");
  const live = new LiveExchange(record.path, (listener) => record.watch(listener));
  record.append(...script[0]!);
  record.append(...user("first"));
  const first = live.snapshot();
  record.append(...user("second"));
  expect(first).toHaveLength(1);
  expect(live.snapshot()).toHaveLength(2);
});
