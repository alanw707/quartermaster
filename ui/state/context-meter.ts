/**
 * The composer's context meter: how full the model's context window was at the
 * session's last request, from the Context Usage Report
 * (`GET /api/sessions/:id/context`, src/context-report.ts). Pure, so bun test
 * reaches it.
 */

/** How the meter reads: quiet, worth a glance, or close to the limit. */
export type MeterLevel = "ok" | "high" | "full";

export type Meter = {
  /** Tokens the last request sent (input + cached-read + cache-write). */
  used: number;
  /** The model's context window, or null when none is known. */
  limit: number | null;
  /** `used` as a share of `limit`, 0 to 1 (capped); null without a limit. */
  share: number | null;
  level: MeterLevel;
};

/**
 * The meter from the report: the last turn that has figures. Undefined before
 * any request (nothing to show). `limit` overrides the report's, for a window
 * switched since its last request (ADR-0018: the switch applies from the next one).
 */
export function meterOf(report: { limit: { tokens: number | null }; turns: readonly { total?: number }[] }, limit?: number | null): Meter | undefined {
  const last = report.turns.findLast((turn) => typeof turn.total === "number");
  if (!last) return undefined;
  const used = last.total!;
  const max = limit !== undefined ? limit : report.limit.tokens;
  const share = max ? Math.min(1, used / max) : null;
  return { used, limit: max, share, level: levelOf(share) };
}

/** When the meter warns: from 60% a Handoff soon is wise; from 80% it is due. No limit known, no warning. */
export function levelOf(share: number | null): MeterLevel {
  if (share === null) return "ok";
  if (share >= 0.8) return "full";
  if (share >= 0.6) return "high";
  return "ok";
}
