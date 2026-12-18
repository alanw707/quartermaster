import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { qmHome } from "../paths.ts";
import type { Session } from "../runner.ts";
import { connect } from "../gateway.ts";
import { resolveModel } from "../model-roles.ts";
import { readJobs } from "../workers/jobs.ts";
import { sha256 } from "../requests.ts";
import { discoverWorkflows } from "../workflows/file.ts";
import { stageMessage } from "../workflows/state.ts";
import { sameFailure, GOAL_REPEAT_LIMIT, type RoundFailure, goalBudget, limitReached, answerableDecisionKey, asksForDecision, awaitingDecision, blockReason, HANDOFF_PAUSE, goalTaskCount, blankPlan, type Plan, type Progress } from "../studio.ts";

function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
const count = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
const text = (s: unknown, max: number) => typeof s === "string" && s.length <= max;
export function validate(plan: Plan, saving = false) {
  requireValue(plan && ["goal", "workflow", "workers"].includes(plan.kind), "Choose a run type.");
  requireValue(
    text(plan.name, 80) && plan.name.trim() && text(plan.description, 500),
    "Give the template a short name and description.",
  );
  requireValue(text(plan.request, 12000) && text(plan.criteria, 4000), "Shorten the request or acceptance criteria.");
  requireValue(
    saving || plan.kind !== "goal" || (plan.request.trim() && plan.criteria.trim()),
    "Enter the goal and at least one success criterion.",
  );
  requireValue(
    plan.kind === "goal" ? count(plan.tokenLimit === undefined ? goalBudget(plan) : plan.tokenLimit, 1, Number.MAX_SAFE_INTEGER) : count(plan.requests!, 1, 1000) && count(plan.minutes!, 1, 1440),
    plan.kind === "goal" ? "Set a positive integer token budget." : "Set valid request and time limits.",
  );
  requireValue(
    Array.isArray(plan.steps) && count(plan.steps.length, 1, plan.kind === "workflow" ? 20 : 1),
    "Use 1–20 stages in a workflow.",
  );
  const names = new Set<string>();
  for (const s of plan.steps) {
    requireValue(text(s.name, 100) && s.name.trim() && !names.has(s.name.trim()), "Give each stage a distinct name.");
    names.add(s.name.trim());
    requireValue(
      text(s.instructions, 12000) && (plan.kind !== "workflow" || s.instructions.trim() || s.skill?.trim()),
      "Add instructions to " + s.name + ".",
    );
    requireValue(typeof s.gate === "boolean" && count(s.retries, 0, 5), "Choose 0–5 retries per stage.");
    requireValue(s.checks === "all" || (Array.isArray(s.checks) && s.checks.every((c) => text(c, 120))), "Choose valid checks.");
    requireValue((!s.skill || text(s.skill, 100)) && (!s.model || text(s.model, 180)), "Invalid skill or model.");
    requireValue(
      Array.isArray(s.jobs) && s.jobs.length <= 4 && (plan.kind !== "workers" || s.jobs.length),
      "Assign one to four workers.",
    );
    if (s.jobs.length) {
      for (const job of s.jobs)
        requireValue(
          job && (!job.model || text(job.model, 180)) && ["read", "write"].includes(job.access),
          "Choose valid worker access and model.",
        );
      readJobs({ jobs: s.jobs });
    }
  }
  requireValue(JSON.stringify(plan).length <= 120000, "This plan is too large.");
  return plan;
}

const folder = () => join(qmHome(), "desktop-templates");
export function library(cwd?: string) {
  const root = folder();
  const saved: Plan[] = [];
  const warnings: string[] = [];
  if (existsSync(root))
    for (const name of readdirSync(root)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      try {
        saved.push(validate(JSON.parse(readFileSync(join(root, name), "utf8")), true));
      } catch {
        warnings.push("A saved template could not be opened.");
      }
    }
  const found = cwd ? discoverWorkflows(cwd) : { workflows: [], notices: [] };
  const project = found.workflows.map((w) => ({
    ...blankPlan("workflow"),
    name: w.name,
    description: w.description,
    steps: w.stages.map((s, i) => ({
      ...s,
      instructions: [!i && w.preamble, s.instructions].filter(Boolean).join("\n\n"),
      jobs: [],
      retries: 0,
    })),
  }));
  return { saved, project, warnings: [...warnings, ...found.notices] };
}

export function saveTemplate(plan: Plan, replace: boolean) {
  validate(plan, true);
  const root = folder();
  mkdirSync(root, { recursive: true });
  const target = join(root, sha256(plan.name.trim().toLowerCase()).replace("sha256:", "") + ".json");
  if (!replace && existsSync(target))
    throw new Error("A template with that name exists. Choose another name or replace the saved copy.");
  const temp = join(root, crypto.randomUUID() + ".tmp");
  writeFileSync(temp, JSON.stringify(plan), { flag: "wx" });
  renameSync(temp, target);
}

type Hooks = { update: (progress: Progress) => void; workersEnded: () => void; switched: () => void };
const active = (s: Progress) => !["stopped", "complete"].includes(s.status);

/** How often a run's counters alone (requests, tokens) are told to the app while they change. */
export const PROGRESS_MS = 250;

/**
 * The most of the workers' reports a run keeps, in its `desktop_run` snapshots and on the stream.
 * The next round's prompt reads 24,000 characters of them; each worker's own record keeps its whole report.
 */
export const REPORT_CHARS = 64_000;
const JOB_HEADING = /^## Job \d+ of \d+ \([^\n]+\)\s*$/gm;

/** A workers' report cut to `REPORT_CHARS`, each job's part cut alike so every job keeps its heading and its start. */
export function capReport(report: string | undefined): string | undefined {
  if (report === undefined || report.length <= REPORT_CHARS) return report;
  const headings = [...report.matchAll(JOB_HEADING)].map((match) => match.index!);
  const starts = headings.length && headings[0] === 0 ? headings : [0, ...headings];
  const parts = starts.map((start, i) => report.slice(start, starts[i + 1] ?? report.length));
  const share = Math.floor(REPORT_CHARS / parts.length);
  const cut = "\n…(cut; the worker's record has the whole report)\n";
  return parts.map((part) => (part.length <= share ? part : part.slice(0, Math.max(0, share - cut.length)) + cut)).join("");
}

/** Charge completed model responses once, including workers and Handoff turns.
 * Concurrent requests already in flight may take the total over the budget. */
export function goalCharge(session: Session, run: Progress, notify?: () => void) {
  return (tokens: number) => {
    run.tokensUsed = (run.tokensUsed ?? 0) + tokens;
    session.record.append("desktop_tokens", { id: run.id, tokensUsed: run.tokensUsed });
    notify?.();
  };
}

/** Goals have no time limit, but a goal that shows no activity (no event, request
 * or charged response) for this long is treated as stuck and interrupted. Time
 * spent waiting on the developer's answer to a prompt or dialog does not count. */
export const goalIdleMs = () => Number(process.env.QM_GOAL_IDLE_MS) || 30 * 60_000;
export const idleText = (ms: number) => ms >= 60_000 ? Math.round(ms / 60_000) + " min" : Math.round(ms / 1000) + " s";
const waitKey = (event: { type: string; toolCallId?: string; dialogId?: string }) =>
  event.type.startsWith("permission_") ? "p:" + event.toolCallId : event.type.startsWith("dialog_") ? "d:" + event.dialogId : "budget";
export function idleWatch(onIdle: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waiting = new Set<string>();
  const arm = () => {
    clearTimeout(timer);
    timer = waiting.size ? undefined : setTimeout(onIdle, goalIdleMs());
  };
  arm();
  return {
    activity(event?: { type: string }) {
      if (event && /^(permission|dialog|budget)_asked$/.test(event.type)) waiting.add(waitKey(event));
      else if (event && /^(permission_decided|dialog_answered|budget_decided)$/.test(event.type)) waiting.delete(waitKey(event));
      arm();
    },
    stop: () => clearTimeout(timer),
  };
}

/** Recovered runs require explicit Resume. */
export class DesktopRun {
  state?: Progress;
  private abort?: AbortController;
  private since = 0;
  private stopping = false;
  private reviewInterrupted = false;
  /** A counters-only change waiting to be told, and when progress was last told. */
  private countedTimer: ReturnType<typeof setTimeout> | undefined;
  private toldAt = 0;
  constructor(
    private session: Session,
    private hooks: Hooks,
  ) {
    session.record.watch(event => {
      const r = this.state;
      if (r?.plan.kind !== "goal" || r.status !== "running") return;
      // Only actual delivery invalidates an audit. A queued item may be edited or removed.
      if (r.review && event.type === "user_message" && !event.by && (event.delivery === "steer" || event.delivery === "followUp")) {
        this.reviewInterrupted = true;
      }
      const count = goalTaskCount(event);
      if (count !== undefined) r.openTasks = count;
    });
    const old = session.previousRun;
    if (old) {
      // A fresh core has no exit promise with which to clear the prior blocker.
      if (old.status === "blocked" && blockReason(old) === "unconfirmedExit") session.restoreUnconfirmedExit(old.id);
      this.state =
        old.status === "running"
          ? { ...old, status: "paused", note: "Session reopened. Review progress and resume when ready." }
          : old;
      if (old.plan.kind === "workflow" && active(old) && session.pendingGate)
        this.state = { ...old, status: "approval", note: "Waiting for your decision" };
    }
  }
  get engaged() {
    return !!this.state && active(this.state);
  }
  private update(status: Progress["status"], note: string, reason: Progress["blockReason"] = "other") {
    const state = this.state!;
    if (this.since) {
      const now = Date.now();
      state.elapsed += Math.max(0, now - this.since);
      this.since = now;
    }
    state.status = status;
    if (status === "blocked") state.blockReason = reason;
    else delete state.blockReason;
    state.note = note;
    this.session.record.append("desktop_run", { progress: state });
    this.tell();
  }

  /** Tell the run as it stands now, in place of any counters-only change waiting. */
  private tell() {
    clearTimeout(this.countedTimer);
    this.countedTimer = undefined;
    this.toldAt = Date.now();
    if (this.state) this.hooks.update(this.state);
  }

  /**
   * A request or a charged response changed the run's counters, which its own
   * events record (`desktop_request`, `desktop_tokens`): told at most every
   * `PROGRESS_MS`, the last change always told.
   */
  private counted() {
    if (this.countedTimer) return;
    const wait = this.toldAt + PROGRESS_MS - Date.now();
    if (wait <= 0) return this.tell();
    this.countedTimer = setTimeout(() => this.tell(), wait);
  }
  start(plan: Plan) {
    validate(plan);
    requireValue(!this.engaged, "Finish or stop the current run first.");
    const flow = this.session.workflowNow;
    requireValue(!flow || flow.finished, "Finish or stop the current workflow first.");
    requireValue(this.session.canDelegate || plan.steps.every((s) => !s.jobs.length), "Workers are disabled for this session.");
    if (plan.kind === "workflow") {
      const stages = plan.steps.map(({ name, instructions, skill, checks, gate }) => ({ name, instructions, skill, checks, gate }));
      this.session.startWorkflow(plan.name, "", "", {
        name: plan.name,
        description: plan.description,
        stages,
        preamble: "",
        source: "desktop",
        hash: sha256(JSON.stringify(stages)),
      });
    }
    this.state = { id: crypto.randomUUID(), plan, stage: 0, attempt: 0, used: 0, elapsed: 0, note: "Starting", status: "running" };
    return this.run();
  }
  resumeLimits(limits?: unknown) {
    const r = this.state;
    requireValue(r && active(r), "No active run.");
    requireValue(blockReason(r) !== "unconfirmedExit", "Confirm command exit and retry removal before resuming.");
    requireValue((r.status === "paused" || r.status === "blocked") && !this.abort && !this.session.pendingGate,
      "Wait for the current action or approval.");
    if (r.plan.kind === "goal") {
      const current = goalBudget(r.plan);
      const tokenLimit = limits === undefined ? current : (limits as Partial<Plan> | null)?.tokenLimit;
      requireValue(typeof tokenLimit === "number" && count(tokenLimit, current, Number.MAX_SAFE_INTEGER),
        "Enter a whole token total at least as large as the current budget.");
      requireValue(tokenLimit > (r.tokensUsed ?? 0), "Token budget reached. Raise the total in Progress.");
      return { tokenLimit };
    }
    let requests = r.plan.requests!, minutes = r.plan.minutes!;
    if (limits !== undefined) {
      const proposed = limits as Partial<Pick<Plan, "requests" | "minutes">> | null;
      requireValue(proposed && typeof proposed === "object", "Set valid request and time limits.");
      const nextRequests = proposed.requests === undefined ? requests : proposed.requests;
      const nextMinutes = proposed.minutes === undefined ? minutes : proposed.minutes;
      requireValue(count(nextRequests, requests, 1000) && count(nextMinutes, minutes, 1440),
        "Limits cannot decrease or exceed 1,000 requests and 1,440 minutes.");
      requests = nextRequests;
      minutes = nextMinutes;
    }
    requireValue(r.used < requests && r.elapsed < minutes * 60000,
      "Run limit reached. Raise the exhausted limits in Progress → Adjust limits.");
    return { requests, minutes };
  }
  control(action: "stop" | "pause" | "resume", limits?: unknown) {
    const r = this.state;
    requireValue(r && active(r), "No active run.");
    requireValue(action === "resume" || limits === undefined, "Limits can only be adjusted when resuming.");
    if (action === "resume") {
      const next = this.resumeLimits(limits);
      const budgetBlocked = blockReason(r) === "limit";
      if (awaitingDecision(r)) r.continueAttempt = true;
      else if (r.status === "blocked" && !budgetBlocked && limits === undefined) {
        if (r.plan.kind !== "goal") r.attempt = 0;
        r.review = false;
        delete r.continueAttempt;
        // Retry after a repeated failure starts counting again.
        delete r.failure;
      }
      r.plan = { ...r.plan, ...next };
      delete r.limitReached;
      return this.run();
    }
    if (this.stopping && r.status === "running") return;
    if (action === "pause") requireValue(!!this.abort, "Only a running task can be paused.");
    this.stopping = action === "stop";
    if (this.abort) {
      this.abort.abort();
      this.session.interrupt();
    } else return this.finishStop();
  }
  private async finishStop() {
    if (this.stopping && this.state?.plan.kind === "goal") {
      if (!(await this.session.stopGoalJobs(this.state.id))) {
        delete this.state.limitReached;
        return this.update("blocked", "Could not confirm command exit. Check Workers before retrying removal.", "unconfirmedExit");
      }
    }
    const flow = this.session.workflowNow;
    if (this.stopping && this.state?.plan.kind === "workflow" && flow && !flow.finished) this.session.stopWorkflow();
    this.update(this.stopping ? "stopped" : "paused", this.stopping ? "Stopped by you." : "Paused. Resume when ready.");
  }
  gate(approved: boolean) {
    if (!approved) {
      this.state!.attempt = 0;
      this.update("paused", "Stage reopened. Send feedback, then resume.");
      return;
    }
    return this.run();
  }
  answer(decision: string, text: string) {
    const r = this.state;
    requireValue(r && answerableDecisionKey(r) === decision && !this.session.handoffDue, "The goal is no longer waiting for this answer.");
    this.resumeLimits();
    r.continueAttempt = true;
    return this.run(text);
  }
  private async run(answer?: string) {
    const r = this.state!,
      p = r.plan,
      session = this.session;
    const controller = (this.abort = new AbortController());
    this.stopping = false;
    this.since = Date.now();
    const goal = p.kind === "goal";
    const until = goal ? Infinity : this.since + p.minutes! * 60000 - r.elapsed;
    const atLimit = () => limitReached(r) || Date.now() >= until;
    let exhausted = false, stalled = false;
    const idle = goal ? idleWatch(() => {
      stalled = true;
      controller.abort();
      session.interrupt();
    }) : undefined;
    const timeout = goal ? undefined : setTimeout(
      () => {
        exhausted = true;
        controller.abort();
        session.interrupt();
      },
      Math.max(1, until - this.since),
    );
    const alive = () => !controller.signal.aborted && !exhausted;
    // One gate for the run's limits, its workers included; removed when the run ends.
    const ungate = session.addRequestGate({
      permit: () => {
        if (!alive()) return false;
        if (atLimit()) {
          exhausted = true;
          return false;
        }
        r.used++;
        idle?.activity();
        session.record.append("desktop_request", { id: r.id, used: r.used, elapsed: r.elapsed + Math.max(0, Date.now() - this.since) });
        this.counted();
        return true;
      },
      ...(idle ? {
        charge: goalCharge(session, r, () => { idle.activity(); this.counted(); }),
        activity: (event: { type: string }) => idle.activity(event),
      } : {}),
    });
    /** Record a failed round; true once it has repeated GOAL_REPEAT_LIMIT times. */
    const failed = (kind: RoundFailure["kind"], detail: string) => {
      const next = { kind, detail };
      r.failure = { ...next, count: sameFailure(r.failure, next) ? r.failure!.count + 1 : 1 };
      r.note = detail;
      return r.failure.count >= GOAL_REPEAT_LIMIT;
    };
    const repeated = () => this.update("blocked",
      `The same problem repeated for ${r.failure!.count} rounds: ${r.failure!.detail}`.slice(0, 400) + " Review the session, then Retry.", "other");
    this.update("running", "Preparing work");
    try {
      while (alive()) {
        const flow = p.kind === "workflow" ? session.workflowNow : undefined;
        if (p.kind === "workflow" && !flow) throw new Error("The workflow is unavailable. Stop this run and start again.");
        if (flow?.finished)
          return this.update(
            flow.status === "done" ? "complete" : "stopped",
            flow.status === "done" ? "All stages finished." : "Workflow stopped.",
          );
        if (flow?.status === "awaiting_approval") return this.update("approval", "Waiting for your decision");
        if (flow && r.stage !== flow.stage) {
          r.stage = flow.stage;
          r.attempt = 0;
          r.report = undefined;
          r.call = undefined;
          r.assigned = undefined;
          delete r.continueAttempt;
        }
        const step = p.steps[r.stage]!;
        if (atLimit()) {
          exhausted = true;
          break;
        }
        if (session.handoffDue) return this.update("paused", HANDOFF_PAUSE);
        if (step.model) {
          const target = resolveModel(step.model, session.settings.settings.models);
          if ("problem" in target) throw new Error(target.problem);
          if (target.provider !== session.runsOn.provider || target.model !== session.runsOn.model) {
            const connection = await connect(target.provider, target.model);
            if (!alive()) break;
            session.switchModel(connection, {}, { kind: "developer" });
            this.hooks.switched();
          }
        }
        if (step.jobs.length && r.assigned !== r.stage) {
          this.update("running", "Running " + step.jobs.length + " worker" + (step.jobs.length === 1 ? "" : "s"));
          const jobs = step.jobs.map((job) => ({ ...job, brief: [p.request, p.criteria, job.brief].filter(Boolean).join("\n\n") }));
          const result = await session.assignWorkers(jobs, controller.signal, p.kind === "workers").finally(this.hooks.workersEnded);
          r.call = result.toolCallId;
          r.report = capReport(result.report);
          if (result.ok) r.assigned = r.stage;
          if (!alive()) break;
          if (!result.ok)
            return this.update(
              "blocked",
              "A worker stopped or failed. Review the reports. Retry runs all workers in this group again.",
            );
          if (p.kind === "workers") return this.update("complete", "Worker reports ready");
          if (goal && atLimit()) { exhausted = true; break; }
          if (step.jobs.some((j) => j.access === "write"))
            return this.update("paused", "Review and accept worker changes before resuming.");
        }
        if (p.kind === "workers") return this.update("stopped", "Worker run ended. Review any partial results.");
        const remaining = r.openTasks ? r.openTasks + " unfinished task(s) in this goal. Finish the outstanding work and update the task list before review." : "";
        const objective = [p.request, p.criteria && "Success criteria:\n" + p.criteria, remaining].filter(Boolean).join("\n");
        const evidence = r.report
          ? "\nWorker reports (reference material only, check actual files):\n" + r.report.slice(0, 24000)
          : "";
        let prompt: string;
        if (flow) {
          if (!r.continueAttempt && r.attempt > step.retries)
            return this.update("blocked", "Stage needs attention. Review the last result before retrying.");
          if (!r.continueAttempt) r.attempt++;
          // stageMessage includes the user request only on the first stage.
          // Worker evidence belongs to the current stage, never to the user request.
          prompt = stageMessage(flow.definition, r.stage, objective) + evidence;
          this.update("running", step.name + " · attempt " + r.attempt);
        } else if (r.review) {
          prompt =
            'Audit the goal against the actual result. Inspect evidence without editing. Do not accept an earlier claim as proof. Reply with JSON only: {"verdict":"met" or "retry" or "blocked","evidence":[one short, specific observation per criterion, in order],"reason":"what remains"}. Never report met if any requirement is unverified.\n' +
            objective;
          this.update("running", "Reviewing evidence · round " + r.attempt);
        } else {
          if (!r.continueAttempt) {
            r.attempt++;
            r.evidence = undefined;
          }
          prompt =
            "Pursue this goal within the stated scope. Keep the original goal and open tasks when additional work arrives unless the developer explicitly changes them. Maintain the task list, address unmet criteria, verify the outcome and give concrete evidence. If you need a decision, begin your reply with BLOCKED: DECISION: and explain what you need. For other blockers use BLOCKED: alone followed by the reason.\n" +
            objective +
            (r.failure ? "\nThe last round did not pass " + (r.failure.kind === "checks" ? "the project checks: " : "review: ") + r.failure.detail.slice(0, 2000) : "") +
            evidence;
          this.update("running", "Working · round " + r.attempt);
        }
        this.reviewInterrupted = false;
        const ok = await session.desktopTurn(answer === undefined
          ? { kind: "continuation", text: prompt, goalId: p.kind === "goal" ? r.id : undefined }
          : { kind: "answer", text: answer, goalId: r.id });
        answer = undefined;
        if (!alive()) {
          if (!r.review && (exhausted || (p.kind === "goal" && !this.stopping))) r.continueAttempt = true;
          break;
        }
        delete r.continueAttempt;
        if (!ok || session.lastTurnInterrupted)
          return this.update("blocked", "Turn interrupted or provider unavailable. Check the session.", "interrupted");
        const reply = session.lastReply()?.trim() ?? "";
        if (/^BLOCKED:/i.test(reply)) return this.update("blocked", reply.slice(0, 400),
          p.kind === "goal" && !r.review && asksForDecision(reply) ? "decision" : "other");
        if (flow) continue;
        // A side reply requires a fresh audit, not another round.
        if (this.reviewInterrupted) r.review = false;
        if (r.openTasks && !r.review) continue;
        if (!r.review) {
          if (session.checks.length) {
            const verdict = await session.runChecks();
            if (!alive()) {
              if (exhausted || (p.kind === "goal" && !this.stopping)) r.continueAttempt = true;
              break;
            }
            if (!verdict.verified) {
              if (failed("checks", [...verdict.whyNot].sort().join(", "))) return repeated();
              continue;
            }
          }
          r.review = true;
          continue;
        }
        r.review = false;
        let audit;
        try {
          audit = JSON.parse(reply.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ""));
        } catch {
          return this.update("blocked", "No structured review received. Inspect the last response.");
        }
        r.evidence = Array.isArray(audit?.evidence) ? audit.evidence.filter((s: unknown) => typeof s === "string" && s.trim()) : [];
        if (audit?.verdict === "met" && r.evidence!.length >= p.criteria.split("\n").filter((s) => s.trim()).length) {
          if (r.openTasks) continue;
          if (session.checks.length) {
            // Even read-only audit shell calls invalidate autoIgnore results.
            // Refresh those checks once, without consuming another goal round.
            let verdict = session.verdict();
            const names = verdict.checks.filter(c => c.required && c.outcome === "stale").map(c => c.name);
            if (names.length) {
              verdict = await session.runChecks({ names });
              if (!alive()) break;
            }
            if (!verdict.verified) {
              if (failed("checks", [...verdict.whyNot].sort().join(", "))) return repeated();
              continue;
            }
          }
          return this.update(
            "complete",
            session.checks.length
              ? "Model review and configured checks passed."
              : "Model review passed. No project checks configured.",
          );
        }
        if (audit?.verdict !== "retry")
          return this.update("blocked", String(audit?.reason || "Review needs more evidence.").slice(0, 400));
        if (failed("retry", String(audit.reason || "Review asked for another round.").trim())) return repeated();
      }
    } catch (error) {
      if (alive()) this.update("blocked", error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timeout);
      idle?.stop();
      this.abort = undefined;
      ungate();
      if (exhausted && !this.stopping) {
        r.limitReached = true;
        this.update("blocked", goal ? "Token budget reached. Increase the total to resume." : "Request or time limit reached. Adjust limits to resume this run.", "limit");
      }
      else if (stalled && !this.stopping)
        this.update("blocked", `No activity for ${idleText(goalIdleMs())}. Check the session for a stuck command, then Retry.`, "interrupted");
      else if (controller.signal.aborted) await this.finishStop();
      this.since = 0;
    }
  }
}
