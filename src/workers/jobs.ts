/** Why a worker was stopped at a turn boundary (ticket 04): its time or token limit, or its context at the Handoff threshold; or a budget's stop (milestone twelve). */
export type WorkerStop = "time" | "tokens" | "context" | "budget";

/**
 * The pure part of delegating (milestone ten; ADR-0023): a `delegate` call's
 * jobs read and checked, a job's model named, the worker's first message
 * framed, and the reports combined into the chief's one result.
 */

/** The most jobs one `delegate` call takes; they run at the same time. */
export const MAX_JOBS = 4;

/**
 * A job's access to the folder: `read`, the worker changes nothing and shares the chief's folder (ticket 01);
 * `write`, the worker works in a worktree of its own, from the chief's HEAD (ticket 03).
 */
export type Access = "read" | "write";

/** A job's time limit when the chief gives none, in minutes (ticket 04). */
export const DEFAULT_TIME_LIMIT_MINUTES = 30;

/** One job as the chief's model wrote it, checked; the time limit filled in. */
export type Job = { title?: string; steps?: string[]; brief: string; review?: string; agent?: string; skills?: string[]; model?: string; access?: Access; files?: string[]; timeLimitMinutes?: number; tokenLimit?: number };
/** A job with its access and time limit settled, by the chief, its agent or the defaults: what a worker is started with. */
export type ReadyJob = Job & { access: Access; timeLimitMinutes: number };

// A job's model is `provider/model` or a role (milestone twelve): read in model-roles.ts.
export { parseModelSpec, type ModelSpec } from "../model-roles.ts";

/** The jobs of a `delegate` call, checked beyond its schema (what a job leaves out stays out, for its agent to say); throws a message for the model when they cannot run. */
export function readJobs(args: unknown): Job[] {
  const jobs = (args as { jobs?: unknown } | undefined)?.jobs;
  if (!Array.isArray(jobs) || jobs.length === 0 || jobs.length > MAX_JOBS) throw new Error(`delegate takes 1 to ${MAX_JOBS} jobs.`);
  return jobs.map((job: { title?: unknown; steps?: unknown; review?: unknown; brief?: unknown; agent?: unknown; skills?: unknown; model?: unknown; access?: unknown; files?: unknown; timeLimitMinutes?: unknown; tokenLimit?: unknown }, i) => {
    if (typeof job?.brief !== "string" || !job.brief.trim()) throw new Error(`Job ${i + 1} has no brief.`);
    const label = (value: unknown): value is string => typeof value === "string" &&
      value.trim().length > 0 && value.length <= 64 && /^[\p{L}\p{M}\p{N} ,’'&–-]+$/u.test(value);
    if (job.title !== undefined && !label(job.title)) throw new Error("Use a short plain job title without code or paths.");
    if (job.steps !== undefined && (!Array.isArray(job.steps) || job.steps.length > 5 || !job.steps.every(label)))
      throw new Error("Use at most five short steps in plain words.");
    if (job.access !== undefined && job.access !== "read" && job.access !== "write") throw new Error(`Job ${i + 1}: access "${String(job.access)}" is not available; give "read" or "write".`);
    if (job.review !== undefined) {
      if (typeof job.review !== "string" || !job.review.trim()) throw new Error(`Job ${i + 1}: name the worker to review.`);
      if (job.access === "write") throw new Error(`Job ${i + 1}: a review must be read-only.`);
    }
    const positive = (value: unknown, what: string) => {
      if (value === undefined) return undefined;
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`Job ${i + 1}: ${what} must be a number above 0.`);
      return value;
    };
    const timeLimitMinutes = positive(job.timeLimitMinutes, "timeLimitMinutes");
    const tokenLimit = positive(job.tokenLimit, "tokenLimit");
    if (tokenLimit !== undefined && tokenLimit < 1) throw new Error(`Job ${i + 1}: tokenLimit must be at least 1.`);
    if (job.files !== undefined && (!Array.isArray(job.files) || job.files.some((file) => typeof file !== "string"))) throw new Error(`Job ${i + 1}: files must be a list of paths.`);
    if (job.skills !== undefined && (!Array.isArray(job.skills) || job.skills.some(name => typeof name !== "string" || !name.trim()))) throw new Error(`Job ${i + 1}: skills must be a list of names.`);
    const files = ((job.files as string[] | undefined) ?? []).map((file) => file.trim()).filter(Boolean);
    return {
      brief: job.brief,
      ...(job.title ? { title: job.title.trim() } : {}),
      ...(job.steps?.length ? { steps: job.steps.map(s => s.trim()) } : {}),
      ...(typeof job.review === "string" ? { review: job.review, access: "read" as const } : {}),
      ...(Array.isArray(job.skills) ? { skills: job.skills.map(String) } : {}),
      ...(typeof job.agent === "string" && job.agent.trim() ? { agent: job.agent.trim() } : {}),
      ...(typeof job.model === "string" && job.model.trim() ? { model: job.model.trim() } : {}),
      ...(job.access !== undefined ? { access: job.access as Access } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(timeLimitMinutes !== undefined ? { timeLimitMinutes } : {}),
      ...(tokenLimit !== undefined ? { tokenLimit: Math.floor(tokenLimit) } : {}),
    };
  });
}

/** What `WORKER.md`'s `{{access}}` stands for; a writing job names its worktree and branch. */
export function accessText(access: Access, worktree?: { path: string; branch: string }): string {
  if (access === "read") return "This is a read-only job: you cannot write or edit files, but you can request approval for read-only shell commands and web searches.";
  const where = worktree ? ` (${worktree.path}, on branch ${worktree.branch})` : "";
  return `This job writes. You work in a git worktree of your own${where}, made from the chief's HEAD: nothing you change reaches the chief's folder unless the developer accepts it. Your writes, edits and commands are asked about as the chief's would be. Quartermaster reports your changes as a diff, and the project's checks, with your reply.`;
}

/** The brief as the worker reads it: the chief's text, then the files in scope when the job names them. */
export function briefText(job: Pick<Job, "brief" | "files" | "steps">): string {
  const brief = job.brief.trim() + (job.steps?.length
    ? "\n\nSet step on the first tool call of each step.\n" + job.steps.map((s, i) => (i + 1) + ". " + s).join("\n") : "");
  return job.files && job.files.length > 0 ? `${brief}\n\nFiles in scope: ${job.files.join(", ")}` : brief;
}

/** The reason a read-only job's worker is given for a call it may not make. */
export const READ_JOB_REFUSAL =
  "This is a read-only job: the worker cannot write or edit files or run this call without permission. It did not run and nothing was changed. Report what is needed instead.";

/** One worker's outcome, as the chief's result reports it. */
export type JobReport = {
  /** The job's access; a writing job's report carries its checks and its diff. */
  access?: Access;
  /** A writing job's worktree, kept after it reports (ticket 05): what the developer accepts or discards later. */
  worktree?: { path: string; branch: string; startHead: string };
  /** A writing job's changes: the worktree's diff against its start, untracked files included; empty for none. */
  diff?: string;
  /** A writing job's checks, as the model is told them (milestone nine); undefined when the project configures none. */
  checks?: string;
  /** A writing job's worktree setup that failed (`worktrees.setup`), in words: its checks then have no baseline. */
  setup?: string;
  /** Stopped at a turn boundary by a limit (ticket 04). */
  stopped?: WorkerStop;
  /** Cancelled by the developer (ticket 05). */
  cancelled?: boolean;
  /** 1-based, in the call's order. */
  job: number;
  /** The worker's session id; undefined when it never started. */
  sessionId?: string;
  provider: string;
  model: string;
  /** The worker's last reply: its report. */
  reply?: string;
  progress?: string;
  /** Why the job has no report, or why its last turn failed: a provider error, an interrupt, a start that failed. */
  problem?: string;
};

/** The heading a job's report goes under in the chief's result. */
export function reportHeading(report: JobReport, of: number): string {
  const who = report.sessionId ? `worker ${report.sessionId}` : "no worker";
  return `## Job ${report.job} of ${of} (${who}, ${report.provider}/${report.model})`;
}

/**
 * A reply's "Open questions" section (ticket 04), taken out of it: the heading line (`## Open questions`, or
 * `Open questions:` alone on its line) and what follows, to the next heading as high or higher, or the end.
 */
export function splitOpenQuestions(reply: string): { body: string; questions?: string } {
  const lines = reply.split(/\r?\n/);
  const at = lines.findIndex((line) => /^\s*(#{1,6}\s*)?open questions\s*:?\s*$/i.test(line));
  if (at < 0) return { body: reply.trim() };
  const level = /^\s*(#+)/.exec(lines[at]!)?.[1]!.length;
  let end = lines.length;
  if (level !== undefined) {
    for (let i = at + 1; i < lines.length; i++) {
      const heading = /^\s*(#+)\s/.exec(lines[i]!);
      if (heading && heading[1]!.length <= level) {
        end = i;
        break;
      }
    }
  }
  const questions = lines.slice(at + 1, end).join("\n").trim();
  const body = [...lines.slice(0, at), ...lines.slice(end)].join("\n").trim();
  return questions ? { body, questions } : { body };
}

/** A fence for text that may hold backticks of its own: one backtick longer than its longest run, at least three. */
function fence(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** Keep the human summary separate from the harness checks and patch.
 * Old records only have the assembled report, so stop at its first section. */
export function jobSummary(text: string) {
  const body = text.split(/^### (?:Checks|Changes|Open questions)\s*$/im, 1)[0]!.trim();
  const heading = /^[ \t]*(?:#+[ \t]*)?\**Not checked\b\**[ \t]*:?[ \t]*/im.exec(body);
  if (!heading) return { outcome: body.slice(0, 420) };
  return {
    outcome: body.slice(0, heading.index).trim().slice(0, 420),
    unchecked: body.slice(heading.index + heading[0].length).split(/^#{1,6}\s/m, 1)[0]!.trim(),
  };
}

/**
 * One job's report, under its heading (ticket 04): the worker's reply, why it has none or was stopped, its open
 * questions; for a writing job, its checks and its changes, gathered by the harness, the diff last so a long one
 * cut short by the output cap loses nothing else.
 */
export function reportText(report: JobReport): string {
  const { body, questions } = splitOpenQuestions(report.reply ?? "");
  const parts = [body || (!report.progress && "(The worker gave no reply.)"), report.problem && `(${report.problem})`, report.progress].filter(Boolean);
  if (questions) parts.push(`### Open questions\n\n${questions}`);
  if (report.access === "write") {
    if (report.checks !== undefined || report.worktree) {
      const checks = report.checks ?? "No checks are configured for this project.";
      parts.push(`### Checks\n\n${report.setup ? `${report.setup}\n\n${checks}` : checks}`);
    }
    if (report.worktree) {
      const { path, branch, startHead } = report.worktree;
      const where = `Worktree ${path}, branch ${branch}, from ${startHead.slice(0, 12)}.`;
      const diff = report.diff ?? "";
      const changes = diff.trim() ? `${where}\n\n${fence(diff)}diff\n${diff.replace(/\n$/, "")}\n${fence(diff)}` : `${where} ${report.diff === undefined && report.problem ? "Diff unavailable." : "No changes."}`;
      parts.push(`### Changes\n\n${changes}`);
    }
  }
  return parts.join("\n\n");
}

/** The chief's `delegate` result: each job's report under its heading, in the call's order. */
export function combineReports(reports: readonly JobReport[], groupSize = reports.length): string {
  return reports.map((report) => `${reportHeading(report, groupSize)}\n\n${reportText(report)}`).join("\n\n");
}
