import { Type } from "@mariozechner/pi-ai";
import { clampThinkingLevel } from "@mariozechner/pi-ai";
import { agentChoices, type AgentProfile } from "../agents/profiles.ts";
import { loadExtensions } from "../extensions.ts";
import type { RunnerEvent, WorkerLabel, WorkerStop } from "../events.ts";
import { connect, type ProviderName } from "../gateway.ts";
import { listModels } from "../model-list.ts";
import type { PermissionLevel } from "../permissions.ts";
import { fillPlaceholders, resolvePrompt } from "../prompts.ts";
import { newSessionId } from "../record.ts";
import { sha256 } from "../requests.ts";
import type { LoadedSettings } from "../settings.ts";
import type { TreeBudget } from "../budget-ledger.ts";
import { checksNoticeText, reportedVerdict } from "../checks/notice.ts";
import type { CheckConfig } from "../checks/config.ts";
import type { Verdict } from "../checks/verdict.ts";
import { createWorktree, shortIdOf, type SessionWorktree } from "../workspace.ts";
import { WorkerProgress } from "./progress.ts";
import { worktreeDiff } from "./evidence.ts";
import { setupFailureText, type WorktreeSetupRun } from "../worktree-setup.ts";
import type { RunningWorkers } from "./running.ts";
import type { UndescribedTool } from "../tools/context.ts";
import type { BriefStart, SessionOptions } from "../session-options.ts";
import { resolveModel, type ResolvedModel } from "../model-roles.ts";
import { accessText, briefText, combineReports, DEFAULT_TIME_LIMIT_MINUTES, MAX_JOBS, readJobs, reportText, type JobReport, type ModelSpec, type ReadyJob } from "./jobs.ts";

export const DELEGATE = "delegate";
export const destination = Symbol("confirmed checkout");

/** The prompt file that frames a brief as the worker's first message (ADR-0012). */
export const WORKER_PROMPT = "WORKER.md";

/** The placeholders `WORKER.md` may use. */
export const WORKER_PLACEHOLDERS = ["brief", "access"] as const;

/** Parameter descriptions stay in code (ADR-0012); the tool's own description is `prompts/tools/delegate.md`. */
export function delegateParameters(roles: Record<string, string>, agents: readonly AgentProfile[] = []) {
  const choices = agentChoices(agents).text;
  const names = Object.keys(roles);
  const model = names.length ? 'Role (' + names.join(', ') + ') or provider/model; default yours.' : 'provider/model; default yours.';
  return Type.Object({
    jobs: Type.Array(
      Type.Object({
        brief: Type.String({ description: "Self-contained brief." }),
        // Typed as always optional; left out of the schema when there is nobody to name.
        ...((choices ? { agent: Type.Optional(Type.String({ description: choices })) } : {}) as { agent: ReturnType<typeof Type.Optional<ReturnType<typeof Type.String>>> }),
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

/** What `delegate` needs of the chief, read when a call runs. */
export type Chief = {
  sessionId: string;
  cwd: string;
  settings: LoadedSettings;
  permissionLevel: PermissionLevel;
  /** The agents found when the chief started; none for a caller that offers no agents. */
  agents?: readonly AgentProfile[];
  /** The model the chief's next request goes to: a job's default. */
  model: ModelSpec;
  /** Avoid importing the runner here. */
  newSession(options: SessionOptions): WorkerSession;
  /** Client-only, not recorded in the chief. */
  emit(event: RunnerEvent): void;
  /** The chief's client's answers: a writing worker's prompts are answered where the chief's are (ticket 03). */
  readAnswer?: import("../session-phase.ts").ReadAnswer;
  /** The chief's running workers, to list and cancel (ticket 05). */
  workers: RunningWorkers;
  gate?: ReturnType<typeof promptGate>;
  /** The tree's budgets (milestone twelve, ticket 03), shared with every worker; absent when none is set. */
  budget?: TreeBudget;
};

/** What `delegate` uses of a worker's session. */
export type WorkerSession = {
  turn(text: string): Promise<boolean>;
  lastReply(): string | undefined;
  interrupt(): unknown;
  end(reason: "reported" | "interrupt" | "cancelled"): void;
  stopAfterStep(reason: string): void;
  readonly checks: readonly CheckConfig[];
  verdict(): Verdict;
  runChecks(): Promise<Verdict>;
  /** Its worktree's setup (`worktrees.setup`), run before its baseline; undefined with none. */
  readonly worktreeSetup?: WorktreeSetupRun | undefined;
  readonly record: { readonly sessionId: string; append(type: string, fields: Record<string, unknown>): unknown };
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
export function delegateTool(chief: () => Chief, roles: Record<string, string>, agents: readonly AgentProfile[] = []): UndescribedTool<ReturnType<typeof delegateParameters>> {
  let reserved = 0;
  return {
    name: DELEGATE,
    readOnly: true,
    label: "Delegate",
    parameters: delegateParameters(roles, agents),
    async execute(toolCallId, args, signal) {
      const jobs = readJobs(args);
      const host = chief();
      const target = (args as { [destination]?: import("../studio.ts").DelegationTarget })[destination];
      // A job's model may be a role the chief's settings map, through the pin (milestone twelve, ADR-0026).
      const { maxPerRun, allowedModels } = host.settings.settings.workers;
      const specs: ResolvedModel[] = [];
      const ready: ReadyJob[] = [];
      const profiles: (AgentProfile | undefined)[] = [];
      const problems: string[] = [];
      for (const [i, job] of jobs.entries()) {
        const agent = job.agent === undefined ? undefined : host.agents?.find((each) => each.name === job.agent);
        if (job.agent !== undefined && !agent) {
          problems.push(`Job ${i + 1}: there is no agent "${job.agent}". There are: ${(host.agents ?? []).map((each) => each.name).join(", ")}.`);
          continue;
        }
        if (agent?.access === "read" && job.access === "write") {
          problems.push(`Job ${i + 1}: agent ${agent.name} only reads; it cannot take a job that writes.`);
          continue;
        }
        // An agent's own model beats the chief's choice for the job.
        const choice = agent?.model ?? job.model;
        const parsed = choice ? resolveModel(choice, host.settings.settings.models) : host.model;
        const problem = "problem" in parsed ? parsed.problem :
          // A cloned project must not decide where the code is sent.
          agent?.model && agent.modelLayer === "project" && parsed.provider !== host.model.provider
            ? `The project's agent ${agent.name} asks for ${parsed.provider}; a project's agent stays on the chief's provider.` :
          allowedModels && !allowedModels.includes(parsed.provider + "/" + parsed.model)
            ? "Model outside workers.allowedModels." : await modelProblem(parsed, host.model);
        if (problem) problems.push(`Job ${i + 1}: ${problem}`);
        else {
          specs.push(parsed as ResolvedModel);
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
      // Resolved once for the call, so every worker of it is framed by the same text.
      const standard = resolvePrompt(WORKER_PROMPT, host.cwd);
      const framing = host.settings.settings.tools.interface === "compact" && standard.layer === "builtin"
        ? resolvePrompt("WORKER-COMPACT.md", host.cwd) : standard;
      // One prompt at a time from this call's workers: the chief's client has one place to answer (ticket 03).
      // Reserve the whole batch synchronously. Concurrent calls cannot share slots.
      if (maxPerRun != null && reserved + jobs.length > maxPerRun) {
        throw new Error("No worker was started. Worker limit for this run reached or exceeded (workers.maxPerRun).");
      }
      reserved += jobs.length;
      const gate = host.gate ?? promptGate();
      const reports = await Promise.all(
        ready.map(async (job, i): Promise<JobReport> => {
          const spec = specs[i]!;
          const agent = profiles[i];
          try {
            return await runJob(host, { toolCallId, target, job, number: i + 1, of: ready.length, spec, ...(agent ? { agent } : {}), framing, gate, ...(signal ? { signal } : {}) });
          } catch (error) {
            return { job: i + 1, provider: spec.provider, model: spec.model, access: job.access, problem: "Worker failed: " + String(error) };
          }
        }),
      );
      return {
        content: [{ type: "text", text: combineReports(reports) }],
        // What the Combined view (ticket 06) needs to accept or discard a worker's work later: its worktree and start.
        details: {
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
    },
  };
}

/**
 * A queue of one: each `ask` runs once those before it have settled, and the session that asked has recorded
 * and told its decision: the next starts a macrotask later, after the asker's own continuation has run.
 */
export function promptGate(): <T>(ask: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(ask: () => Promise<T>) => {
    const run = tail.then(ask, ask);
    tail = run.catch(() => {}).then(() => new Promise((resolve) => setTimeout(resolve, 0)));
    return run;
  };
}

type JobRun = {
  target?: import("../studio.ts").DelegationTarget;
  toolCallId: string;
  job: ReadyJob;
  agent?: AgentProfile;
  number: number;
  of: number;
  spec: ResolvedModel;
  framing: { name: string; text: string; source: string };
  gate: <T>(ask: () => Promise<T>) => Promise<T>;
  signal?: AbortSignal;
};

/** All the tokens a turn has used so far: input, cached or not, and output. What a job's `tokenLimit` counts. */
const tokensUsed = (t: { input: number; output: number; cacheRead: number; cacheWrite: number }) => t.input + t.output + t.cacheRead + t.cacheWrite;

/** Why a worker stopped, in the report's words. */
function stopWords(stop: WorkerStop, job: ReadyJob, share: number | null): string {
  if (stop === "time") return `Stopped at its time limit of ${job.timeLimitMinutes} minutes; this is what the worker had.`;
  if (stop === "budget") return "Stopped at a budget: the developer chose to stop; this is what the worker had.";
  if (stop === "tokens") return `Stopped at its token limit of ${job.tokenLimit} tokens; this is what the worker had.`;
  return `Stopped with its context at the Handoff threshold${share !== null ? ` (${Math.round(share * 100)}%)` : ""}: a worker reports instead of handing off; this is what it had.`;
}

const actionWords: Record<string, string> = {
  shell: "Running", read: "Reading", write: "Writing file", edit: "Editing", grep: "Searching for",
  find: "Finding", ls: "Listing", job: "Checking background job", diagnostics: "Checking",
};

/**
 * One job, run to its report: for a writing job its worktree made first; the worker made, its brief sent as its
 * first turn under its limits, its last reply taken; for a writing job its checks run (if any were not run on its
 * last state) and its diff gathered; the report recorded in the worker's record and the worker ended. Never throws.
 */
async function runJob(host: Chief, run: JobRun): Promise<JobReport> {
  const { spec, number, job } = run;
  const base = { job: number, provider: spec.provider, model: spec.model, access: job.access };
  if (run.signal?.aborted) return { ...base, problem: "The chief's turn was interrupted before this worker started." };
  const sessionId = newSessionId();
  let activity = { brief: job.brief.slice(0, 240), started: Date.now(), action: "Starting", steps: 0, reply: "", output: "" };
  let pending: ReturnType<typeof setTimeout> | undefined;
  const publish = () => {
    pending = undefined;
    host.emit({ type: "worker_activity", workerId: sessionId, activity });
  };
  const progress = (patch: Partial<typeof activity>, streaming = false) => {
    activity = { ...activity, ...patch };
    host.workers.update(sessionId, activity);
    if (streaming) {
      pending ??= setTimeout(publish, 100);
    } else {
      clearTimeout(pending);
      publish();
    }
  };
  const progressLog = new WorkerProgress();
  const label: WorkerLabel = { id: sessionId, job: number };
  let worker: WorkerSession;
  let worktree: SessionWorktree | undefined;
  let failure: string | undefined;
  let stop: WorkerStop | undefined;
  let cancelled = false;
  let text = "";
  const share = host.settings.settings.handoff.contextShare;
  // The toolCallIds of the worker's prompts put to the chief: their decisions go too, so the chief's client closes them.
  const asked = new Set<string>();
  const stopAt = (reason: WorkerStop) => {
    if (stop || cancelled) return;
    stop = reason;
    worker.stopAfterStep(reason);
  };
  try {
    // A writing job works in a worktree of its own, from the chief's HEAD, named by the worker's id (ticket 03).
    if (job.access === "write") worktree = await createWorktree(host.cwd, shortIdOf(sessionId), job.files, run.target);
    const cwd = worktree?.path ?? host.cwd;
    const connection = await connect(spec.provider, spec.model);
    const extensions = await loadExtensions({ cwd, settings: host.settings, model: connection.model.id, sessionId });
    text = fillPlaceholders(run.framing.text, { brief: briefText(job), access: accessText(job.access, worktree) });
    const startedFrom: BriefStart = {
      kind: "brief",
      chief: host.sessionId,
      toolCallId: run.toolCallId,
      job: number,
      access: job.access,
      text,
      prompt: { name: run.framing.name, source: run.framing.source, hash: sha256(run.framing.text) },
      ...(job.files ? { files: job.files } : {}),
      timeLimitMinutes: job.timeLimitMinutes,
      ...(job.tokenLimit !== undefined ? { tokenLimit: job.tokenLimit } : {}),
    };
    const effort = run.agent?.effort;
    worker = host.newSession({
      ...(run.agent ? { agent: run.agent } : {}),
      ...(effort ? { thinking: connection.model.reasoning ? (clampThinkingLevel(connection.model, effort) as typeof effort) : "off" as const } : {}),
      workerCancelled: () => cancelled || !!run.signal?.aborted || stop === "time",
      connection,
      cwd,
      settings: host.settings,
      extensions,
      permissionLevel: host.permissionLevel,
      // Its prompts are the chief's client's to answer, one at a time, under the chief's rules (ticket 03).
      ...(host.readAnswer ? { readAnswer: host.readAnswer } : {}),
      promptGate: run.gate,
      rulesFolder: host.cwd,
      // The tree's budgets: checked before each of its requests, and paused with the rest of the tree (milestone twelve).
      ...(host.budget ? { budget: host.budget } : {}),
      ...(worktree ? { worktree } : {}),
      // The role the job named, recorded as `session_start.role`: a fallback listed for it applies (ADR-0026).
      ...(spec.role !== undefined ? { role: spec.role } : {}),
      onEvent: (event: RunnerEvent) => {
        progressLog.observe(event);
        if (event.type === "thinking_start") progress({ action: "Thinking", output: "" });
        if (event.type === "text_delta") progress({ action: "Writing", reply: ((activity.action === "Writing" ? activity.reply : "") + event.text).slice(-2000), output: "" }, activity.action === "Writing");
        if (event.type === "tool_call") {
          const args = event.arguments as Record<string, unknown> | undefined;
          const subject = [event.inner === undefined && event.name === "shell" ? args?.summary : undefined, args?.path, args?.pattern, args?.command, args?.query].find(v => typeof v === "string");
          const name = event.inner ?? event.name;
          progress({ action: (actionWords[name] ?? name) + (subject ? " · " + String(subject).split("\n")[0]!.slice(0, 140) : ""), steps: activity.steps + 1, output: "" });
        }
        if (event.type === "tool_output") progress({ output: event.text.slice(-500) }, true);
        if (event.type === "tool_result") progress({ action: event.isError ? "Reviewing an error" : "Reviewing results", output: event.text.slice(-320) });
        if (event.type === "permission_asked") progress({ action: "Waiting for approval" });
        if (event.type === "failure") failure = event.text.replace(/^qm: /, "");
        // A budget's stop (milestone twelve, ticket 03) ended its turn at a request boundary: it reports what it had.
        if (event.type === "budget_stopped" && !stop && !cancelled) stop = "budget";
        if (event.type === "permission_asked" || event.type === "permission_prefix_asked") {
          asked.add(event.toolCallId);
          host.emit({ ...event, worker: label });
        }
        if (event.type === "permission_decided" && asked.delete(event.toolCallId)) host.emit({ ...event, worker: label });
        // Limits (ticket 04), judged after each response: the turn stops at its next boundary.
        if (event.type === "usage_progress") {
          if (job.tokenLimit !== undefined && tokensUsed(event.turn) >= job.tokenLimit) stopAt("tokens");
          const { tokens, limit } = event.context;
          if (share !== null && limit && tokens / limit >= share) stopAt("context");
        }
      },
      startedFrom,
    });
  } catch (error) {
    return {
      ...base,
      ...(worktree ? { worktree: { path: worktree.path, branch: worktree.branch, startHead: worktree.startHead } } : {}),
      problem: `The worker could not start: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const kept = worktree ? { worktree: { path: worktree.path, branch: worktree.branch, startHead: worktree.startHead } } : {};
  host.workers.add({ workerId: sessionId, toolCallId: run.toolCallId, job: number, provider: spec.provider, model: spec.model, access: job.access, ...kept }, () => {
    cancelled = true;
    worker.interrupt();
  });
  let report: JobReport;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const interrupt = () => worker.interrupt();
  try {
    host.emit({ type: "worker_started", toolCallId: run.toolCallId, job: number, workerId: sessionId, provider: spec.provider, model: spec.model, access: job.access, ...kept });
    progress({ action: "Working" });
    run.signal?.addEventListener("abort", interrupt);
    // A longer delay than a timer holds would fire at once.
    timer = setTimeout(() => stopAt("time"), Math.min(job.timeLimitMinutes * 60_000, 2 ** 31 - 1));
    let ok = false;
    try {
      if (!cancelled && !run.signal?.aborted) ok = await worker.turn(text);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    const reply = worker.lastReply();
    // A setup that failed is said beside the checks, so a check failing on the starting state is not read as the worker's.
    const setupRun = worktree ? worker.worktreeSetup : undefined;
    const setup = setupRun ? setupFailureText(setupRun) : undefined;
    // A writing job's evidence (ticket 04): its checks, run on its last state unless they already were, then its diff.
    let checks: string | undefined;
    let diff: string | undefined;
    if (worktree) {
      try {
        if (!cancelled && !run.signal?.aborted && !stop && worker.checks.length > 0) {
          let found = worker.verdict();
          if (found.checks.some((check) => !check.latest || check.outcome === "stale")) found = await worker.runChecks();
          checks = checksNoticeText(reportedVerdict(found));
        } else if (worker.checks.length > 0) {
          checks = "Not run: the worker was " + (cancelled ? "cancelled." : "interrupted.");
        }
      } catch (error) {
        checks = `The checks could not run: ${error instanceof Error ? error.message : String(error)}`;
      }
      try {
        diff = await worktreeDiff(worktree.path, worktree.startHead);
      } catch (error) {
        diff = undefined;
        failure ??= `its diff could not be read: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    const interrupted = run.signal?.aborted === true;
    const problem = cancelled
      ? "Cancelled by the developer; this is what the worker had."
      : interrupted
        ? "The chief's turn was interrupted; this is what the worker had."
        : stop
          ? stopWords(stop, job, share)
          : !ok || failure
            ? `The worker's turn failed: ${failure ?? "unknown error"}`
            : undefined;
    report = {
      ...base,
      sessionId,
      ...(reply !== undefined ? { reply } : {}),
      ...(problem ? { progress: progressLog.summary() } : {}),
      ...(problem ? { problem } : {}),
      ...kept,
      ...(diff !== undefined ? { diff } : {}),
      ...(checks !== undefined ? { checks } : {}),
      ...(setup !== undefined ? { setup } : {}),
      ...(stop && !cancelled && !interrupted ? { stopped: stop } : {}),
      ...(cancelled ? { cancelled: true } : {}),
    };
    // The report as the chief gets it, in the worker's record before its end: the chief's result can be checked against it.
    worker.record.append("worker_report", {
      toolCallId: run.toolCallId,
      job: number,
      text: reportText(report),
      ...(report.stopped ? { stopped: report.stopped } : {}),
      ...(cancelled ? { cancelled: true } : {}),
      ...kept,
    });
    progress({ action: "Finishing" });
  } catch (error) {
    report = { ...base, ...kept, sessionId, problem: "Worker reporting failed: " + String(error) };
  } finally {
    clearTimeout(timer);
    clearTimeout(pending);
    run.signal?.removeEventListener("abort", interrupt);
    host.workers.remove(sessionId);
  }
  try {
    worker.end(cancelled ? "cancelled" : run.signal?.aborted ? "interrupt" : "reported");
  } catch (error) {
    report.problem = [report.problem, "Worker cleanup failed: " + String(error)].filter(Boolean).join(" ");
  }
  const outcome = cancelled ? "cancelled" : report.stopped ? "stopped" : report.problem ? "failed" : "reported";
  host.emit({ type: "worker_ended", toolCallId: run.toolCallId, job: number, workerId: sessionId, outcome, ...(report.stopped ? { stopped: report.stopped } : {}) });
  return report;
}
