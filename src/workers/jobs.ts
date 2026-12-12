import { isProvider, PROVIDERS, type ProviderName } from "../gateway.ts";

/**
 * The pure part of delegating (milestone ten; ADR-0023): a `delegate` call's
 * jobs read and checked, a job's model named, the worker's first message
 * framed, and the reports combined into the chief's one result.
 */

/** The most jobs one `delegate` call takes; they run at the same time. */
export const MAX_JOBS = 4;

/** A job's access to the folder. Only `read` is built so far: the worker changes nothing (ticket 01). */
export type Access = "read";

/** One job as the chief's model wrote it, checked. */
export type Job = { brief: string; model?: string; access: Access };

/** A model as `provider/model`. */
export type ModelSpec = { provider: ProviderName; model: string };

/**
 * `provider/model` read: the provider before the first `/`, the model id after it, which may hold
 * more slashes. A problem in words when it is not one: no slash, an empty part, or no such provider.
 */
export function parseModelSpec(spec: string): ModelSpec | { problem: string } {
  const at = spec.indexOf("/");
  const provider = at < 0 ? "" : spec.slice(0, at).trim();
  const model = at < 0 ? "" : spec.slice(at + 1).trim();
  if (!provider || !model) return { problem: `"${spec}" is not provider/model, such as anthropic/claude-sonnet-4-5` };
  if (!isProvider(provider)) return { problem: `"${spec}" names no provider qm has (${PROVIDERS.join(", ")})` };
  return { provider, model };
}

/** The jobs of a `delegate` call, checked beyond its schema; throws a message for the model when they cannot run. */
export function readJobs(args: unknown): Job[] {
  const jobs = (args as { jobs?: unknown } | undefined)?.jobs;
  if (!Array.isArray(jobs) || jobs.length === 0 || jobs.length > MAX_JOBS) throw new Error(`delegate takes 1 to ${MAX_JOBS} jobs.`);
  return jobs.map((job: { brief?: unknown; model?: unknown; access?: unknown }, i) => {
    if (typeof job?.brief !== "string" || !job.brief.trim()) throw new Error(`Job ${i + 1} has no brief.`);
    if (job.access !== undefined && job.access !== "read") throw new Error(`Job ${i + 1}: access "${String(job.access)}" is not available; jobs are read-only.`);
    return { brief: job.brief, ...(typeof job.model === "string" && job.model.trim() ? { model: job.model.trim() } : {}), access: "read" as const };
  });
}

/** What `WORKER.md`'s `{{access}}` stands for. */
export function accessText(access: Access): string {
  return access === "read"
    ? "This is a read-only job: you cannot write or edit files, and a shell command runs only when the user's always-allow rules allow it."
    : "";
}

/** The reason a read-only job's worker is given for a call it may not make. */
export const READ_JOB_REFUSAL =
  "This is a read-only job: the worker cannot write or edit files, or run a command the user's always-allow rules do not allow. It did not run and nothing was changed. Report what is needed instead.";

/** One worker's outcome, as the chief's result reports it. */
export type JobReport = {
  /** 1-based, in the call's order. */
  job: number;
  /** The worker's session id; undefined when it never started. */
  sessionId?: string;
  provider: string;
  model: string;
  /** The worker's last reply: its report. */
  reply?: string;
  /** Why the job has no report, or why its last turn failed: a provider error, an interrupt, a start that failed. */
  problem?: string;
};

/** The heading a job's report goes under in the chief's result. */
export function reportHeading(report: JobReport, of: number): string {
  const who = report.sessionId ? `worker ${report.sessionId}` : "no worker";
  return `## Job ${report.job} of ${of} (${who}, ${report.provider}/${report.model})`;
}

/**
 * The chief's `delegate` result: each job's report under its heading, in the call's order. A job
 * without a reply says why; one whose turn failed after a reply gives both.
 */
export function combineReports(reports: readonly JobReport[]): string {
  return reports
    .map((report) => {
      const body = [report.reply?.trim() || "(The worker gave no reply.)", ...(report.problem ? [`(${report.problem})`] : [])].join("\n\n");
      return `${reportHeading(report, reports.length)}\n\n${body}`;
    })
    .join("\n\n");
}
