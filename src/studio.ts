/** Desktop plans are data. Only an explicit Start action runs one. */
export type Assignment = {
  brief: string;
  model?: string;
  agent?: string;
  access?: "read" | "write";
  files?: string[];
  timeLimitMinutes?: number;
  tokenLimit?: number;
};
export type AssignmentPreview = { access: "read" | "write"; model: string };

export type Step = {
  name: string;
  instructions: string;
  checks: "all" | string[];
  gate: boolean;
  model?: string;
  skill?: string;
  retries: number;
  jobs: Assignment[];
};
export type Plan = {
  kind: "goal" | "workflow" | "workers";
  name: string;
  description: string;
  request: string;
  criteria: string;
  minutes?: number;
  requests?: number;
  tokenLimit?: number;
  steps: Step[];
};
export type DelegationTarget = { sourceId: string; sessionId: string; root: string; branch: string; head: string; permission: string };
export type Progress = {
  target?: DelegationTarget;
  id: string;
  plan: Plan;
  status: "running" | "paused" | "blocked" | "approval" | "complete" | "stopped";
  stage: number;
  attempt: number;
  /** Request sequence for decisions and non-goal limits. */
  used: number;
  tokensUsed?: number;
  elapsed: number;
  note: string;
  assigned?: number;
  report?: string;
  call?: string;
  evidence?: string[];
  /** Count from successful task tool results during this goal, not earlier session plans. */
  openTasks?: number;
  review?: boolean;
  /** The last round's failure, told to the next round and counted while it repeats. */
  failure?: RoundFailure;
  limitReached?: true;
  blockReason?: "limit" | "rounds" | "interrupted" | "unconfirmedExit" | "decision" | "other";
  /** Live snapshot only. A restart or Handoff never grants permission to resume. */
  resumeQueued?: true;
  continueAttempt?: true;
};
/** `kind` "checks": `detail` lists the failing checks' reasons, sorted.
 * `kind` "retry": `detail` is the audit's own reason, written by the model. */
export type RoundFailure = { kind: "checks" | "retry"; detail: string; count: number };
/** A goal stops when this many rounds in a row fail the same way. */
export const GOAL_REPEAT_LIMIT = 3;

/** Whether a round's failure repeats the previous round's. Without a round
 * limit this is what stops a goal that is making no progress. */
export function sameFailure(previous: RoundFailure | undefined, next: Omit<RoundFailure, "count">): boolean {
  if (!previous || previous.kind !== next.kind) return false;
  // Check reasons come from the harness, sorted: exact. Audit reasons are the
  // model's own words, so ignore case, digits, punctuation and spacing.
  if (next.kind === "checks") return previous.detail === next.detail;
  return normalReason(previous.detail) === normalReason(next.detail);
}
const normalReason = (text: string) =>
  text.toLowerCase().replace(/[\d\p{P}\p{S}]+/gu, " ").replace(/\s+/g, " ").trim();

export const DEFAULT_GOAL_TOKENS = 20_000_000;
export const goalBudget = (plan: Plan) => plan.tokenLimit ?? DEFAULT_GOAL_TOKENS;
export function limitReached(r: Progress) {
  return r.plan.kind === "goal" ? (r.tokensUsed ?? 0) >= goalBudget(r.plan)
    : r.used >= r.plan.requests! || r.elapsed >= r.plan.minutes! * 60000;
}

/** Only records written before typed blockers need to infer the reason from prose. */
export function blockReason(r: Progress): Progress["blockReason"] {
  if (r.blockReason) return r.blockReason;
  if (r.limitReached || r.note.startsWith("Request or time limit reached.")) return "limit";
  if (r.note.startsWith("Round limit reached.")) return "rounds";
  if (r.note.startsWith("Turn interrupted or provider unavailable.")) return "interrupted";
  if (r.note.startsWith("Could not confirm command exit.")) return "unconfirmedExit";
}

/** New prompts request an explicit marker. Older replies may be questions
 * or imperatives; plain status reports are not invitations to resume. */
export function asksForDecision(reply: string): boolean {
  return /^BLOCKED:\s*(?:DECISION:|(?:please\s+)?(?:choose|select|specify|clarify|confirm|provide|pick|decide)\b|need (?:your )?(?:input|decision|clarification)\b|.*[?？])/is.test(reply);
}

export function awaitingDecision(r: Progress): boolean {
  return r.plan.kind === "goal" && r.status === "blocked" && !r.review &&
    (r.blockReason === "decision" || ((!r.blockReason || r.blockReason === "other") && asksForDecision(r.note)));
}

/** Explicit Retry and Resume may wait behind a side reply. The core still
 * validates limits and approvals both when queued and when consumed. */
export function canQueueResume(r: Progress): boolean {
  return r.plan.kind === "goal" && (r.status === "paused" || r.status === "blocked") && blockReason(r) !== "unconfirmedExit";
}

/** Each new decision follows a new reserved request, including after restart. */
export function answerableDecisionKey(r?: Progress): string | undefined {
  if (!r || !awaitingDecision(r) || r.resumeQueued || limitReached(r) || r.limitReached) return;
  return r.id + ":" + r.used;
}

export function runStatus(r: Progress): string {
  if (r.resumeQueued) return "Resume queued";
  if (answerableDecisionKey(r)) return "Awaiting your answer";
  if (r.plan.kind === "goal" && r.status === "blocked") {
    const reason = blockReason(r);
    if (limitReached(r)) return "Token budget reached";
    if (reason === "limit" || reason === "rounds") return "Ready to retry";
    if (reason === "interrupted") return "Goal interrupted";
  }
  return r.status[0]!.toUpperCase() + r.status.slice(1);
}

export const EXTERNAL_TASK_PREFIX = "[external] ";

/** A failed or interrupted update cannot replace the last known list. */
export function goalTaskCount(event: import("./record.ts").SessionEvent): number | undefined {
  if (event.type !== "tool_result") return;
  const result = event.message as { toolName?: string; isError?: boolean; details?: { items?: unknown } } | undefined;
  if (result?.toolName !== "tasks" || result.isError !== false) return;
  const items = result.details?.items;
  if (!Array.isArray(items) || !items.every(item => item && ["pending", "done", "in_progress"].includes(item.status))) return;
  // A content marker survives compact status updates and Handoffs without a new task schema.
  return items.filter(item => {
    if (item.status === "done") return false;
    return item.status !== "pending" || typeof item.content !== "string" || !item.content.startsWith(EXTERNAL_TASK_PREFIX) || !item.content.slice(EXTERNAL_TASK_PREFIX.length).trim();
  }).length;
}

export const HANDOFF_PAUSE = "Context limit approaching. Hand off before continuing.";

/** Reads a stored text (the Output Store's, by SHA-256): undefined when it is not there. */
export type ReadStored = (sha256: string) => string | undefined;

/**
 * The run a `desktop_run` event records (#14). An older record's event holds the whole run (`progress`). A newer
 * one holds the run without its plan and its workers' report: the plan is the `desktop_plan` recorded when it
 * last changed (`plans`, by `planSha256`), the report is in the Output Store (`reportRef`, read by `read`).
 * Undefined when the event holds no run, or names a plan not recorded.
 */
export function runOf(event: import("./record.ts").SessionEvent, plans: (sha256: string) => Plan | undefined, read?: ReadStored): Progress | undefined {
  const progress = event.progress as Progress | undefined;
  if (!progress || typeof progress !== "object") return undefined;
  const planSha = typeof event.planSha256 === "string" ? event.planSha256 : undefined;
  const plan = progress.plan ?? (planSha ? plans(planSha) : undefined);
  if (!plan) return undefined;
  const ref = event.reportRef as { sha256?: unknown } | undefined;
  const report = progress.report ?? (typeof ref?.sha256 === "string" ? read?.(ref.sha256) : undefined);
  return { ...progress, plan, ...(report !== undefined ? { report } : {}) };
}

/** The plans a record's `desktop_plan` events hold, by SHA-256: what `runOf` looks a run's plan up in. */
export function recordedPlans(events: readonly import("./record.ts").SessionEvent[]): (sha256: string) => Plan | undefined {
  return (sha256) => events.findLast((event) => event.type === "desktop_plan" && event.sha256 === sha256)?.plan as Plan | undefined;
}

/**
 * Recover the last reservation too, even if the app exited during a request. `read` reads the workers' report
 * from the Output Store of the record's session; without it a newer record's run comes back without its report.
 */
export function recoverRun(events: readonly import("./record.ts").SessionEvent[], read?: ReadStored): Progress | undefined {
  const snapshot = events.findLast((event) => event.type === "desktop_run");
  const state = snapshot ? runOf(snapshot, recordedPlans(events), read) : undefined;
  if (!state) return;
  const recovered = { ...state };
  // Also recover usage while an automatic Handoff had the goal paused.
  const charge = events.findLast(e => e.type === "desktop_tokens" && e.id === state.id);
  if (charge) recovered.tokensUsed = Math.max(state.tokensUsed ?? 0, Number(charge.tokensUsed) || 0);
  // Requests are recorded alone (`desktop_request`), not as a snapshot each, also while a paused goal's Handoff turn runs.
  const reservation = events.findLast((event) => event.type === "desktop_request" && event.id === state.id);
  recovered.used = Math.max(state.used, Number(reservation?.used) || 0);
  recovered.elapsed = Math.max(state.elapsed, Number(reservation?.elapsed) || 0);
  if (state.status !== "running") return recovered;
  if (state.plan.kind === "goal") {
    // The snapshot already includes all earlier results. Only recover the crash window.
    let foundTasks = false;
    for (let i = events.length - 1; i >= 0 && events[i] !== snapshot; i--) {
      const event = events[i]!;
      // A delivered side request invalidates the interrupted audit even if a later task update exists.
      if (recovered.review && event.type === "user_message" && !event.by &&
          (event.delivery === "steer" || event.delivery === "followUp")) recovered.review = false;
      if (!foundTasks) {
        const count = goalTaskCount(event);
        if (count !== undefined) { recovered.openTasks = count; foundTasks = true; }
      }
      if (foundTasks && !recovered.review) break;
    }
  }
  return recovered;
}

export const step = (name = "", instructions = "", checks: Step["checks"] = [], gate = false): Step => ({
  name,
  instructions,
  checks,
  gate,
  retries: 1,
  jobs: [],
});
export const blankPlan = (kind: Plan["kind"]): Plan => ({
  kind,
  name: kind === "goal" ? "Goal" : kind === "workers" ? "Workers" : "New workflow",
  description: "",
  request: "",
  criteria: "",
  ...(kind === "goal" ? { tokenLimit: DEFAULT_GOAL_TOKENS } : { minutes: 30, requests: 40 }),
  steps: [{ ...step(kind === "workflow" ? "First stage" : "Work"), jobs: kind === "workers" ? [{ brief: "", access: "read" }] : [] }],
});
/** Explicit shortcuts only. Normal discussion, imported content and queued text are not triggers. */
export function goalRequest(text: string): string | undefined {
  const match = /^(?:goal:|\/goal(?=\s|$))\s*/i.exec(text.trimStart());
  return match ? text.trimStart().slice(match[0].length).trim() : undefined;
}

export function quickGoal(request: string, useGoalRole: boolean): Plan {
  const plan = blankPlan("goal");
  if (useGoalRole) plan.steps[0]!.model = "goal";
  return {
    ...plan, request,
    criteria: "Complete every requested deliverable in the original goal and verify each with concrete evidence. Do not claim success for missing or untested work.",
  };
}

function workflow(name: string, description: string, ...steps: Step[]): Plan {
  return { ...blankPlan("workflow"), name, description, steps };
}
export const templates: Plan[] = [
  workflow(
    "Feature",
    "Plan a change, build it and review the result.",
    step("Plan", "Inspect the code. Define the scope, acceptance criteria and verification plan. Make no edits yet.", [], true),
    step("Build", "Implement the approved scope and add regression tests. Preserve unrelated work.", "all"),
    step("Review", "Compare the final diff against the acceptance criteria. Report remaining risks.", "all", true),
  ),
  workflow(
    "Bugfix",
    "Reproduce a bug and prevent it from returning.",
    step("Reproduce", "Find a minimal reproduction. Capture the exact failing observation before changing production code."),
    step("Repair", "Fix the cause, add a regression test and rerun the original reproduction.", "all"),
  ),
  workflow(
    "Review",
    "Inspect correctness, security and maintainability.",
    step("Inspect", "Review the requested changes without editing files. Trace key paths and reproduce suspected failures safely."),
    step("Prioritize", "Check each finding against the code. Report severity, location, impact and a focused fix. Do not edit."),
  ),
  workflow(
    "Polish",
    "Refine layout, accessibility and interaction details.",
    step("Inspect", "Walk the requested user journey at narrow and wide sizes. Record keyboard, focus, spacing and contrast issues."),
    step("Refine", "Fix reproducible issues and check the same journey again. Include before and after evidence.", "all"),
  ),
  workflow(
    "Optimize",
    "Measure a baseline, improve it and compare.",
    step("Baseline", "Choose a representative workload. Record a baseline, variability and correctness criteria."),
    step("Optimize", "Profile and improve the dominant cost. Repeat the same workload and retain only measured improvements.", "all"),
  ),
  workflow(
    "Release",
    "Check readiness and prepare a local package.",
    step("Readiness", "Review the diff, version, tests and outstanding risks. Do not publish, tag or push.", "all", true),
    step("Package", "Build and smoke-test local artifacts. Report paths and limitations. Do not publish, tag or push.", "all", true),
  ),
  workflow(
    "Pursue",
    "Break a goal into tasks and verify each outcome.",
    step("Define", "Identify measurable acceptance criteria, constraints and blockers. Maintain the task list."),
    step("Deliver", "Work through the tasks and run focused checks. Reproduce and repair failures within scope.", "all"),
    step("Audit", "Verify every criterion against the actual result. Report evidence and unresolved items.", "all"),
  ),
];

/** A human-readable summary in the conversation. The Reports view keeps the full diff. */
export function teamUpdate(run: Progress | undefined) {
  if (!run?.report || run.plan?.kind !== "workers" || !["complete", "blocked"].includes(run.status)) return;
  const briefs = run.plan.steps[run.stage]?.jobs ?? [];
  const parts = run.report.split(/^## Job \d+ of \d+ \([^\n]+\)\s*$/gm).filter(s => s.trim());
  const reports = parts.slice(0, briefs.length).map((part, i) => {
    const text = part.split(/^### Changes\s*$/m)[0]!.trim();
    return { brief: briefs[i]!.brief, text: text.length > 1600 ? text.slice(0, 1600) + "…" : text };
  });
  if (reports.length) return { kind: "team_update" as const, reports, blocked: run.status === "blocked" };
}
