/** Presentation metadata for a shell job, shared by live events and recorded Chat. */
export type BackgroundJob = { id: number; running?: boolean; exitCode?: number; stopped?: true; stopRequested?: true; exitUnknown?: true; quietPoll?: true };

export function backgroundJobOf(name: string, details: unknown, changed: boolean): BackgroundJob | undefined {
  if (changed || (name !== "shell" && name !== "job") || !details || typeof details !== "object") return;
  const d = details as Record<string, unknown>;
  if (typeof d.job !== "number" || !Number.isSafeInteger(d.job) || d.job < 1) return;
  if (name === "shell") return { id: d.job };
  if (typeof d.running !== "boolean") return;
  // A preview rule can replace the result text. Don't group that result away.
  const whole = (d.shown as { rule?: string } | undefined)?.rule === "whole";
  const filesChanged = d.change !== undefined || (Array.isArray(d.changes) && d.changes.length > 0);
  return {
    id: d.job, running: d.running,
    ...(typeof d.exitCode === "number" ? { exitCode: d.exitCode } : {}),
    ...(d.stopRequested === true ? { stopRequested: true } : {}),
    ...(d.exitUnknown === true ? { exitUnknown: true } : {}),
    ...(d.stopped === true ? { stopped: true } : {}),
    ...(d.quietPoll === true && d.running && !d.stopped && d.exitCode === undefined && whole && !filesChanged ? { quietPoll: true } : {}),
  };
}
