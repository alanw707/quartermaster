import { expect, test } from "bun:test";
import { contextReport } from "../src/context-report.ts";
import { turnHeads } from "../src/inspect.ts";
import { changesOf, logicalTurns as fromRestore } from "../src/checkpoints/restore.ts";
import { logicalTurns } from "../src/turns.ts";
import type { SessionEvent } from "../src/record.ts";

const user = (text: string) => ({ type: "user_message", message: { role: "user", content: text } });
const change = (id: string, logicalTurn: number) => ({ type: "file_changed", toolCallId: id, logicalTurn, path: "a.txt", before: "a", after: "b" });
/** Three logical turns; the second fell back to another model part-way, so it has two `turn_usage`s. */
function fallbackRecord(legacy: boolean): SessionEvent[] {
  const usage = (turn: number, logicalTurn: number, partialTurn = false) =>
    legacy ? { type: "turn_usage", turn } : { type: "turn_usage", turn, logicalTurn, ...(partialTurn ? { partialTurn } : {}) };
  const events = [
    { type: "session_start", sessionId: "s" },
    user("first"), change("c1", 1), usage(1, 1),
    user("second"), usage(2, 2, true),
    { type: "model_changed", reason: { kind: "fallback" } },
    change("c2", 2), usage(3, 2),
    user("third"), change("c3", 3), usage(4, 3),
  ];
  return events.map((event, seq) => ({ seq, time: "2026-01-01T00:00:00.000Z", ...event }) as SessionEvent);
}

for (const legacy of [false, true]) {
  test(`the Inspector, the Context report and Restore number turns alike after a model fallback${legacy ? " (a record from before logicalTurn)" : ""}`, () => {
    const events = fallbackRecord(legacy);
    expect(fromRestore).toBe(logicalTurns);
    expect(turnHeads(events).map((head) => [head.turn, head.message])).toEqual([[1, "first"], [2, "second"], [3, "third"]]);
    expect(contextReport(events).turns.map((turn) => turn.turn)).toEqual([1, 2, 3]);
    if (!legacy) expect(changesOf(events).map((c) => c.turn)).toEqual([1, 2, 3]);
  });
}
