import type { JobStatus } from "../../src/tools/job.ts";

export function jobOutcome(job: JobStatus): string {
  if (job.endedAt === undefined) return "Running";
  if (job.stopped) return "Stopped";
  if (job.exitCode === undefined) return "Exit unknown";
  if (job.exitCode === 0) return "Completed";
  return `Failed · Exit ${job.exitCode}${job.resolved ? " · resolved by retry" : ""}`;
}

export function activityAlert(jobs: readonly JobStatus[], failedWorkers: number): string | undefined {
  let failed = failedWorkers, unknown = 0;
  for (const job of jobs) {
    if (job.endedAt === undefined || job.stopped || job.resolved) continue;
    if (job.exitCode === undefined) unknown++;
    else if (job.exitCode !== 0) failed++;
  }
  return [failed && `${failed} failed`, unknown && `${unknown} unknown`].filter(Boolean).join(" · ") || undefined;
}
