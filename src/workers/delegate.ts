import { Type } from "@mariozechner/pi-ai";
import { loadExtensions } from "../extensions.ts";
import type { RunnerEvent } from "../events.ts";
import { connect, type ProviderName } from "../gateway.ts";
import { listModels } from "../model-list.ts";
import type { PermissionLevel } from "../permissions.ts";
import { fillPlaceholders, resolvePrompt } from "../prompts.ts";
import { newSessionId } from "../record.ts";
import { sha256 } from "../requests.ts";
import type { LoadedSettings } from "../settings.ts";
import type { UndescribedTool } from "../tools/context.ts";
import type { BriefStart, SessionOptions } from "../runner.ts";
import { accessText, combineReports, MAX_JOBS, parseModelSpec, readJobs, type Job, type JobReport, type ModelSpec } from "./jobs.ts";

/**
 * `delegate` (milestone ten, tickets 01 and 02; ADR-0023): the chief's resident tool. One call
 * takes 1 to 4 jobs; each runs as a Worker, a session of its own in this process with its own
 * record, model and cost, started from a brief (`started_from { kind: "brief" }`). They run at
 * the same time; the call returns once every one has reported, their replies combined under one
 * heading each. A worker never has `delegate` itself: one level.
 */

/** The tool's name. */
export const DELEGATE = "delegate";

/** The prompt file that frames a brief as the worker's first message (ADR-0012). */
export const WORKER_PROMPT = "WORKER.md";

/** The placeholders `WORKER.md` may use. */
export const WORKER_PLACEHOLDERS = ["brief", "access"] as const;

/** Parameter descriptions stay in code (ADR-0012); the tool's own description is `prompts/tools/delegate.md`. */
export const DELEGATE_PARAMETERS = Type.Object({
  jobs: Type.Array(
    Type.Object({
      brief: Type.String({ description: "Everything the worker needs; it sees nothing else." }),
      model: Type.Optional(Type.String({ description: "provider/model; default yours." })),
      access: Type.Optional(Type.Literal("read")),
    }),
    { minItems: 1, maxItems: MAX_JOBS },
  ),
});

/** What `delegate` needs of the chief, read when a call runs. */
export type Chief = {
  sessionId: string;
  cwd: string;
  settings: LoadedSettings;
  permissionLevel: PermissionLevel;
  /** The model the chief's next request goes to: a job's default. */
  model: ModelSpec;
  /** Make a worker's session: `new Session(options)`, given by the runner, which this module does not import. */
  newSession(options: SessionOptions): WorkerSession;
};

/** What `delegate` uses of a worker's session. */
export type WorkerSession = {
  readonly record: { readonly sessionId: string };
  turn(text: string): Promise<boolean>;
  lastReply(): string | undefined;
  interrupt(): unknown;
  end(reason: "reported" | "interrupt"): void;
};

/**
 * Whether a job may run on `spec`: the chief's own model always; another among the models
 * `listModels` gives for its provider, which needs the provider logged in. A problem in words otherwise.
 */
export async function modelProblem(spec: ModelSpec, chief: ModelSpec): Promise<string | undefined> {
  if (spec.provider === chief.provider && spec.model === chief.model) return undefined;
  let ids: string[];
  try {
    ids = (await listModels(spec.provider as ProviderName)).map((model) => model.id);
  } catch (error) {
    return `${spec.provider}/${spec.model}: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (ids.includes(spec.model)) return undefined;
  return `${spec.provider}/${spec.model} is not a model ${spec.provider} offers here. Run: qm models`;
}

/** The `delegate` tool for the chief `chief()` describes. */
export function delegateTool(chief: () => Chief): UndescribedTool<typeof DELEGATE_PARAMETERS> {
  return {
    name: DELEGATE,
    label: "Delegate",
    parameters: DELEGATE_PARAMETERS,
    async execute(toolCallId, args, signal) {
      const jobs = readJobs(args);
      const host = chief();
      // Every job's model is checked before any worker starts: one wrong name starts none.
      const specs: ModelSpec[] = [];
      const problems: string[] = [];
      for (const [i, job] of jobs.entries()) {
        const parsed = job.model ? parseModelSpec(job.model) : host.model;
        const problem = "problem" in parsed ? parsed.problem : await modelProblem(parsed, host.model);
        if (problem) problems.push(`Job ${i + 1}: ${problem}`);
        else specs.push(parsed as ModelSpec);
      }
      if (problems.length > 0) throw new Error(`No worker was started. ${problems.join(" ")}`);
      // Resolved once for the call, so every worker of it is framed by the same text.
      const framing = resolvePrompt(WORKER_PROMPT, host.cwd);
      const reports = await Promise.all(
        jobs.map((job, i) => runJob(host, { toolCallId, job, number: i + 1, spec: specs[i]!, framing, ...(signal ? { signal } : {}) })),
      );
      return {
        content: [{ type: "text", text: combineReports(reports) }],
        details: { workers: reports.map(({ job, sessionId, provider, model, problem }) => ({ job, ...(sessionId ? { sessionId } : {}), provider, model, ok: !problem })) },
      };
    },
  };
}

type JobRun = {
  toolCallId: string;
  job: Job;
  number: number;
  spec: ModelSpec;
  framing: { name: string; text: string; source: string };
  signal?: AbortSignal;
};

/** One job, run to its report: the worker made, its brief sent as its first turn, its last reply taken, the worker ended. Never throws. */
async function runJob(host: Chief, run: JobRun): Promise<JobReport> {
  const { spec, number } = run;
  const base = { job: number, provider: spec.provider, model: spec.model };
  if (run.signal?.aborted) return { ...base, problem: "The chief's turn was interrupted before this worker started." };
  let worker: WorkerSession;
  let failure: string | undefined;
  let text = "";
  try {
    const connection = await connect(spec.provider, spec.model);
    const sessionId = newSessionId();
    const extensions = await loadExtensions({ cwd: host.cwd, settings: host.settings, model: connection.model.id, sessionId });
    text = fillPlaceholders(run.framing.text, { brief: run.job.brief.trim(), access: accessText(run.job.access) });
    const startedFrom: BriefStart = {
      kind: "brief",
      chief: host.sessionId,
      toolCallId: run.toolCallId,
      job: number,
      access: run.job.access,
      text,
      prompt: { name: run.framing.name, source: run.framing.source, hash: sha256(run.framing.text) },
    };
    worker = host.newSession({
      connection,
      cwd: host.cwd,
      settings: host.settings,
      extensions,
      permissionLevel: host.permissionLevel,
      onEvent: (event: RunnerEvent) => {
        if (event.type === "failure") failure = event.text.replace(/^qm: /, "");
      },
      startedFrom,
    });
  } catch (error) {
    return { ...base, problem: `The worker could not start: ${error instanceof Error ? error.message : String(error)}` };
  }
  const stop = () => worker.interrupt();
  run.signal?.addEventListener("abort", stop);
  let ok = false;
  try {
    ok = await worker.turn(text);
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    run.signal?.removeEventListener("abort", stop);
  }
  const interrupted = run.signal?.aborted === true;
  worker.end(interrupted ? "interrupt" : "reported");
  const reply = worker.lastReply();
  const problem = interrupted ? "The chief's turn was interrupted; this is what the worker had." : !ok ? `The worker's turn failed: ${failure ?? "unknown error"}` : undefined;
  return { ...base, sessionId: worker.record.sessionId, ...(reply !== undefined ? { reply } : {}), ...(problem ? { problem } : {}) };
}

