import { resolveModel, specText, type ModelSpec } from "./model-roles.ts";
import { goalBudget } from "./studio.ts";
import type { Session } from "./runner.ts";
import type { AssignmentPreview, Plan } from "./studio.ts";
import { prepareJobs } from "./workers/delegate.ts";
import { readJobs } from "./workers/jobs.ts";

function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
export const count = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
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
          job && (!job.model || text(job.model, 180)) &&
            (job.agent === undefined || (text(job.agent, 180) && job.agent.trim() === job.agent && job.agent.length)) &&
            ((job.agent && job.access === undefined) || job.access === "read" || job.access === "write"),
          "Choose valid worker access, agent and model.",
        );
      readJobs({ jobs: s.jobs });
    }
  }
  requireValue(JSON.stringify(plan).length <= 120000, "This plan is too large.");
  return plan;
}

export async function previewAssignments(session: Session, plan: Plan): Promise<AssignmentPreview[][]> {
  validate(plan);
  if (!session.canDelegate) throw new Error("Workers are disabled for this session.");
  let model: ModelSpec = session.runsOn;
  const promptChars = session.workerPromptChars();
  const result: AssignmentPreview[][] = [];
  for (const step of plan.steps) {
    if (step.model) {
      const target = resolveModel(step.model, session.settings.settings.models);
      if ("problem" in target) throw new Error(target.problem);
      model = target;
    }
    if (!step.jobs.length) {
      result.push([]);
      continue;
    }
    const jobs = readJobs({ jobs: step.jobs });
    for (const job of jobs) job.brief = [plan.request, plan.criteria, job.brief].filter(Boolean).join("\n\n");
    const { ready, specs } = await prepareJobs({ model, settings: session.settings, agents: session.workerProfiles, promptChars }, jobs, !!session.bot);
    result.push(ready.map(({ access }, index) => ({ access, model: specText(specs[index]!) })));
  }
  return result;
}
