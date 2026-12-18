import { expect, test } from "bun:test";
import { PhaseTracker } from "../src/session-phase.ts";
import type { RunnerEvent } from "../src/events.ts";

/** The runner's phase (`Session.phase`), kept from the events it emits. */

const gate = { name: "Feature", stage: "Review", index: 1 } as any;

test("a turn, its checks and a drafting turn are phases; questions wait above them, the first asked first", () => {
  const phases = new PhaseTracker();
  const hear = (event: Partial<RunnerEvent> & { type: string }) => phases.hear(event as RunnerEvent);
  expect(phases.phase(undefined, undefined)).toEqual({ kind: "idle" });
  expect(hear({ type: "text_delta", text: "x" })).toBe(false);
  expect(hear({ type: "turn_started", turn: 1 })).toBe(true);
  const started = phases.phase(undefined, undefined);
  expect(started).toMatchObject({ kind: "turn", turnStartedAt: expect.any(Number) });
  hear({ type: "permission_asked", toolCallId: "t1", name: "shell", arguments: {}, description: "ls" });
  hear({ type: "budget_asked", questionId: "b1" });
  expect(phases.phase({ dialogId: "d1", by: "ext" }, gate)).toMatchObject({ kind: "awaiting", awaiting: { kind: "permission", toolCallId: "t1" }, during: "turn" });
  // A decision for another call leaves the prompt waiting.
  hear({ type: "permission_decided", toolCallId: "other", name: "shell" });
  expect(phases.phase(undefined, undefined)).toMatchObject({ awaiting: { kind: "permission" } });
  hear({ type: "permission_decided", toolCallId: "t1", name: "shell" });
  expect(phases.phase(undefined, undefined)).toMatchObject({ awaiting: { kind: "budget", questionId: "b1" } });
  hear({ type: "budget_decided" });
  expect(phases.phase({ dialogId: "d1", by: "ext" }, gate)).toMatchObject({ awaiting: { kind: "dialog", dialogId: "d1", by: "ext" } });
  hear({ type: "checks_started", names: [], baseline: false });
  expect(phases.phase(undefined, undefined)).toMatchObject({ kind: "checks" });
  hear({ type: "checks_ended", verified: true, whyNot: [], checks: [] });
  phases.draft(true);
  expect(phases.phase(undefined, undefined)).toMatchObject({ kind: "drafting" });
  phases.draft(false);
  hear({ type: "turn_ended", turn: 1, ok: true, interrupted: false });
  expect(phases.phase(undefined, gate)).toEqual({ kind: "awaiting", awaiting: { kind: "gate", workflow: "Feature", stage: "Review" }, during: "idle" });
  // Told once per change; idle is where it started.
  expect(phases.changed(phases.phase(undefined, undefined))).toBe(false);
  expect(phases.changed(phases.phase(undefined, gate))).toBe(true);
  expect(phases.changed(phases.phase(undefined, gate))).toBe(false);
});
