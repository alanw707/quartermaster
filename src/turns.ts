import type { SessionEvent } from "./record.ts";

/**
 * Turn numbers as the developer counts them (the logical turn). A model
 * fallback can split one logical turn across several model accounting records
 * (`turn_usage`), so `turn_usage.turn` alone over-counts after one. Restore,
 * the checks view, the Inspector and the Context report all number turns
 * this way, so their labels agree.
 */

/**
 * Read a record's events in order: for each, the logical turns completed so
 * far (0 before the first `turn_usage`). A request or change belongs to the
 * turn after it. Older records identify a split by the immediately following
 * fallback switch.
 */
export function logicalTurns() {
  let last = 0, splits = 0, legacy = false;
  return (event: SessionEvent): number => {
    if (legacy && event.type === "model_changed" && (event.reason as {kind?: string} | undefined)?.kind === "fallback") {
      splits++;
      last--;
    }
    legacy = false;
    if (event.type === "turn_usage" && typeof event.turn === "number") {
      legacy = typeof event.logicalTurn !== "number";
      last = typeof event.logicalTurn === "number" ? event.logicalTurn - (event.partialTurn ? 1 : 0) : event.turn - splits;
    }
    return last;
  };
}

/** The logical turn a `turn_usage` accounts for, given what `logicalTurns` returned for it: a partial one belongs to the turn still running. */
export function usageTurn(event: SessionEvent, completed: number): number {
  return typeof event.logicalTurn === "number" ? event.logicalTurn : completed;
}
