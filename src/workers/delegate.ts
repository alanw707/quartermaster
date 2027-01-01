import { Type } from "@mariozechner/pi-ai";
import { agentChoices, type AgentProfile } from "../agents/profiles.ts";
import { workerRouter, type WorkerRoute } from "../agents/routing.ts";
import { resolvePrompt } from "../prompts.ts";
import type { UndescribedTool } from "../tools/context.ts";
import { combineReports, DEFAULT_TIME_LIMIT_MINUTES, MAX_JOBS, readJobs, type JobReport, type ReadyJob } from "./jobs.ts";
import { type Chief, promptGate } from "./delegate-types.ts";
import { runJob } from "./run-job.ts";
import { finishedWorker, reviewInput, withWorkerClaim } from "./review.ts";
export * from "./delegate-types.ts";

export const DELEGATE = "delegate";
export const destination = Symbol("confirmed checkout");

/** The prompt file that frames a brief as the worker's first message (ADR-0012). */
export const WORKER_PROMPT = "WORKER.md";

/** The placeholders `WORKER.md` may use. */
export const WORKER_PLACEHOLDERS = ["brief", "access"] as const;

/** Parameter descriptions stay in code (ADR-0012); the tool's own description is `prompts/tools/delegate.md`. */
export function delegateParameters(roles: Record<string, string>, agents: readonly AgentProfile[] = [], requireAgent = false) {
  const choices = agentChoices(agents).text;
  const skills = Type.Optional(Type.Array(Type.String()));
  const review = Type.Optional(Type.String({ description: "Review writer's ID (read-only)." }));
  const names = Object.keys(roles);
  const model = names.length ? 'Role (' + names.join(', ') + ') or provider/model; default yours.' : 'provider/model; default yours.';
  return Type.Object({
    jobs: Type.Array(
      Type.Object({
        title: Type.Optional(Type.String()),
        steps: Type.Optional(Type.Array(Type.String(), { maxItems: 5 })),
        brief: Type.String(choices ? {} : { description: "Self-contained brief." }),
        // Typed as always optional; left out of the schema when there is nobody to name.
        ...((choices ? { agent: Type.Optional(Type.String({ description: requireAgent ? `Required for bot sessions. ${choices}` : choices })) } : {}) as { agent: ReturnType<typeof Type.Optional<ReturnType<typeof Type.String>>> }),
        ...((choices ? { skills, review } : {}) as { skills: typeof skills; review: typeof review }),
        model: Type.Optional(Type.String({ description: model })),
        access: Type.Optional(Type.Union([Type.Literal("read"), Type.Literal("write")], { description: choices ? "Default the agent's, else read." : "Default read." })),
        files: Type.Optional(Type.Array(Type.String(), { description: "Writes: this repo only." })),
        timeLimitMinutes: Type.Optional(Type.Number({ description: choices ? "Default the agent's, else 30." : "Default 30." })),
        tokenLimit: Type.Optional(Type.Number({ description: "Optional: all tokens, incl. cache." })),
      }),
      { minItems: 1, maxItems: MAX_JOBS },
    ),
  });
}

/** The `delegate` tool for the chief `chief()` describes. */
export function delegateTool(chief: () => Chief, roles: Record<string, string>, agents: readonly AgentProfile[] = [], requireAgent = false,
  dispatch?: () => ((id: string, job: Promise<ReturnType<typeof jobResult>>) => void) | undefined,
  reservations = { count: 0 },
): UndescribedTool<ReturnType<typeof delegateParameters>> {
  return {
    name: DELEGATE,
    readOnly: true,
    label: "Delegate",
    parameters: delegateParameters(roles, agents, requireAgent),
    async execute(toolCallId, args, signal) {
      const jobs = readJobs(args);
      const host = chief();
      const target = (args as { [destination]?: import("../studio.ts").DelegationTarget })[destination];
      // A job's model may be a role the chief's settings map, through the pin (milestone twelve, ADR-0026).
      const { maxPerRun } = host.settings.settings.workers;
      const { ready, specs, profiles } = await prepareJobs(host, jobs, requireAgent, host.sessionId);
      // Resolved once for the call, so every worker of it is framed by the same text.
      const standard = resolvePrompt(WORKER_PROMPT, host.cwd);
      const framing = host.settings.settings.tools.interface === "compact" && standard.layer === "builtin"
        ? resolvePrompt("WORKER-COMPACT.md", host.cwd) : standard;
      // One prompt at a time from this call's workers: the chief's client has one place to answer (ticket 03).
      // Reserve the whole batch synchronously. Concurrent calls cannot share slots.
      if (maxPerRun != null && reservations.count + jobs.length > maxPerRun) {
        throw new Error("No worker was started. Worker limit for this run reached or exceeded (workers.maxPerRun).");
      }
      host.reserveJobs?.(jobs.length);
      reservations.count += jobs.length;
      const gate = host.gate ?? promptGate();
      const submit = dispatch?.();
      const running = ready.map(async (job, i): Promise<JobReport> => {
          const spec = specs[i]!;
          const agent = profiles[i];
          try {
            const run = { toolCallId, target, job, number: i + 1, of: ready.length, spec, ...(agent ? { agent } : {}), framing, gate, ...(signal ? { signal } : {}) };
            const id = job.review;
            if (!id) return await runJob(host, run);
            return await withWorkerClaim(id, async () => {
              const review = await reviewInput(host.sessionId, id);
              return runJob(host, { ...run, review, job: { ...job, brief: `${job.brief}\n\n${review.evidence}` } });
            });
          } catch (error) {
            return { job: i + 1, provider: spec.provider, model: spec.model, access: job.access, problem: "Worker failed: " + String(error) };
          }
        });
      if (submit) {
        for (const job of running) submit(toolCallId, job.then(report => jobResult([report], running.length)));
        // Pi ends this tool batch without a speculative model request. The
        // follow-up hook waits for either a user steer or the first report.
        return { content: [{ type: "text", text: "Jobs started. Reports arrive automatically." }], details: { pending: true }, terminate: true };
      }
      return jobResult(await Promise.all(running));
    },
  };
}

function jobResult(reports: JobReport[], groupSize?: number) {
      return {
        content: [{ type: "text" as const, text: combineReports(reports, groupSize) }],
        // What the Combined view (ticket 06) needs to accept or discard a worker's work later: its worktree and start.
        details: {
          ...(groupSize ? { groupSize } : {}),
          workers: reports.map(({ job, sessionId, provider, model, problem, access, worktree, stopped, cancelled }) => ({
            job,
            ...(sessionId ? { sessionId } : {}),
            provider,
            model,
            ok: !problem,
            ...(problem ? { problem } : {}),
            ...(access ? { access } : {}),
            ...(worktree ? { worktree } : {}),
            ...(stopped ? { stopped } : {}),
            ...(cancelled ? { cancelled } : {}),
          })),
        },
      };
}

export async function prepareJobs(host: Pick<Chief, "model" | "settings" | "agents" | "skillNames" | "promptChars">, jobs: ReturnType<typeof readJobs>, requireAgent: boolean, chiefId?: string) {
  const route = workerRouter(host.model, host.settings, host.agents ?? []);
  const specs: WorkerRoute[] = [];
  const ready: ReadyJob[] = [];
  const profiles: (AgentProfile | undefined)[] = [];
  const problems: string[] = [];
  for (const [i, job] of jobs.entries()) {
    if (requireAgent && !job.agent) {
      problems.push(`Job ${i + 1}: bot sessions require a listed specialist.`);
      continue;
    }
    for (const skill of job.skills ?? []) {
      if (!host.skillNames?.includes(skill)) problems.push(`Job ${i + 1}: unknown skill "${skill}".`);
    }
    const agent = job.agent === undefined ? undefined : host.agents?.find((each) => each.name === job.agent);
    if (job.agent !== undefined && !agent) {
      problems.push(`Job ${i + 1}: there is no agent "${job.agent}". There are: ${(host.agents ?? []).map((each) => each.name).join(", ")}.`);
      continue;
    }
    if (agent?.access === "read" && job.access === "write") {
      problems.push(`Job ${i + 1}: agent ${agent.name} only reads; it cannot take a job that writes.`);
      continue;
    }
    const estimated = Math.ceil((job.brief.length + (agent?.instructions.length ?? 0) + (host.promptChars ?? 0)) / 4);
    let author: string | undefined;
    if (job.review) {
      if (!chiefId || !host.agents?.length) throw new Error("Review requires an enabled agent team.");
      const worker = finishedWorker(chiefId, job.review);
      const start = worker.find(e => e.type === "session_start");
      if (start) author = `${start.provider}/${start.model}`;
    }
    const parsed = await route(agent, job.model, estimated, author);
    if ("problem" in parsed) problems.push(`Job ${i + 1}: ${parsed.problem}`);
    else {
      specs.push(parsed);
      profiles.push(agent);
      const tokenLimit = job.tokenLimit ?? agent?.tokenLimit;
      ready.push({
        ...job,
        access: job.access ?? agent?.access ?? "read",
        timeLimitMinutes: job.timeLimitMinutes ?? agent?.timeLimitMinutes ?? DEFAULT_TIME_LIMIT_MINUTES,
        ...(tokenLimit !== undefined ? { tokenLimit } : {}),
      });
    }
  }
  if (problems.length > 0) throw new Error(`No worker was started. ${problems.join(" ")}`);
  return { ready, specs, profiles };
}
