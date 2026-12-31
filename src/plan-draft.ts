/**
 * A plan made by talking (ADR-0037): the developer picks a kind of run and says what they want; the model looks
 * at the project, asks only for what it cannot find out, and answers with the plan as data in its reply. The app
 * shows that as a card, and only the developer's Start runs it. Pure: the core writes the request, the page reads
 * the reply.
 */
import { blankPlan, DEFAULT_GOAL_TOKENS, step, templates, type Assignment, type Plan, type Step } from "./studio.ts";

/** What is being planned: a goal, workers, a workflow by its name, or a workflow still to be described. */
export type PlanPick = { kind: Plan["kind"]; name?: string };

/** The note a planning message is recorded with: what the developer typed, and what it plans. */
export type PlanNote = { typed: string; planning: PlanPick };

export const PLAN_FENCE = "qm-plan";

export const pickLabel = (pick: PlanPick): string =>
  pick.kind === "goal" ? "Goal" : pick.kind === "workers" ? "Delegate" : pick.name ?? "New workflow";

/** What the developer's side of the conversation shows when they picked a run and typed nothing. */
export const pickWords = (pick: PlanPick, request: string): string =>
  request.trim() || (pick.kind === "goal" ? "Help me set a goal." : pick.kind === "workers" ? "Help me delegate some work."
    : pick.name ? `Help me start the ${pick.name} workflow.` : "Help me make a new workflow.");

/** Where the developer's words end and how to answer them begins. */
const ASIDE = "[Quartermaster] ";
/** The developer's own words in a message, without the planning instructions sent with them. */
export const wordsOf = (text: string): string => text.split("\n\n" + ASIDE)[0]!;

const MEANING: Record<Plan["kind"], string> = {
  goal: "A goal: rounds of work in this session, checked after each round, until every success criterion is met or the token budget is spent.",
  workers: "Delegation: one to four independent jobs run by workers at the same time. Each worker sees only its brief and the shared goal text, not this conversation.",
  workflow: "A workflow: steps run in order in this session. A step can stop for the developer's approval when it ends.",
};

/** The message that opens the planning: the developer's words, then how to answer. `checks` are the project's check names. */
export function planRequest(pick: PlanPick, request: string, template: Plan | undefined, checks: readonly string[], agents = "", bot = false): string {
  const base = template && draftOf(template);
  return [
    pickWords(pick, request),
    `${ASIDE}The developer wants to set up a run before it starts. ${MEANING[pick.kind]}`,
    "Do not do the work and do not edit files now. Look at the project first where that answers a question.",
    "Ask only for what you need, cannot find out, and would change the plan: at most three short questions in one message, each with the answer you would choose. If nothing is missing, ask nothing.",
    `When you know enough, end your reply with the plan as JSON in one fenced block marked ${PLAN_FENCE}. The app shows it as a card with a Start button, so do not repeat it in prose, do not tell the developer to copy it, and do not start the work yourself. If they ask for a change, send the whole new block.`,
    "Fields: kind (" + pick.kind + "); name (short); goal (what to achieve, complete enough to work from without this conversation); criteria (array of results that can be checked, required for a goal); " +
      (pick.kind === "workers"
        ? "workers (one to four of {brief, access: \"read\" or \"write\", files?: [paths or globs a writer may change]})."
        : pick.kind === "goal" ? "tokens (optional budget, default " + DEFAULT_GOAL_TOKENS + ")."
        : "steps (array of {name, instructions, checks?: \"all\" or [names], approval?: true to stop for the developer, skill?, model?, workers?}).") +
      (pick.kind === "goal" ? "" : " Optional limits: {requests, minutes}.") + " Leave out what you do not need.",
    agents && `Workers: ${bot ? "Each job requires a listed agent." : "Choose the narrowest fitting agent, or omit if none fits."} Set agent to its name. Omit access for the agent's default, otherwise request no more than it allows. Review completed changes before acceptance. Return fixes to the original worker when appropriate without changing its permissions or model. Available agents: ${agents}.`,
    checks.length ? `The project's checks: ${checks.join(", ")}.` : "The project has no checks set up, so say in the criteria or instructions how to verify the result.",
    base && `Start from this workflow and keep its steps unless the request calls for a change:\n${JSON.stringify(base)}`,
  ].filter(Boolean).join("\n\n");
}

/** A plan as the model writes it: the same fields, short names, defaults left out. */
function draftOf(plan: Plan): Record<string, unknown> {
  return {
    kind: plan.kind, name: plan.name, ...(plan.criteria ? { criteria: lines(plan.criteria) } : {}),
    steps: plan.steps.map(s => ({
      name: s.name, instructions: s.instructions, ...(s.checks === "all" || s.checks.length ? { checks: s.checks } : {}),
      ...(s.gate ? { approval: true } : {}), ...(s.skill ? { skill: s.skill } : {}), ...(s.model ? { model: s.model } : {}),
      ...(s.jobs.length ? { workers: s.jobs } : {}),
    })),
  };
}

const lines = (text: string) => text.split("\n").map(line => line.trim()).filter(Boolean);
const str = (value: unknown, what: string, needed = true): string => {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (needed || (value !== undefined && value !== null && value !== "")) throw new Error(`${what} is missing.`);
  return "";
};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
const whole = (value: unknown, or: number, max: number) => (Number.isInteger(value) && (value as number) > 0 ? Math.min(value as number, max) : or);

function job(value: unknown, n: number): Assignment {
  const it = (value ?? {}) as Record<string, unknown>;
  const agent = it.agent === undefined ? undefined : str(it.agent, `The agent for worker ${n + 1}`);
  if (it.access !== undefined && it.access !== "read" && it.access !== "write") throw new Error(`Choose read or write for worker ${n + 1}.`);
  const access = it.access ?? (agent ? undefined : "read");
  const files = list(it.files).filter((file): file is string => typeof file === "string" && !!file.trim());
  return {
    brief: str(it.brief, `What worker ${n + 1} should do`),
    ...(agent ? { agent } : {}),
    ...(access ? { access } : {}),
    ...(access !== "read" && files.length ? { files } : {}),
    ...(typeof it.model === "string" && it.model.trim() ? { model: it.model.trim() } : {}),
  };
}

function stage(value: unknown, n: number): Step {
  const it = (value ?? {}) as Record<string, unknown>;
  const checks = it.checks === "all" ? "all" : list(it.checks).filter((check): check is string => typeof check === "string");
  return {
    ...step(str(it.name, `The name of step ${n + 1}`), str(it.instructions, `What step ${n + 1} does`, typeof it.skill !== "string"), checks, it.approval === true),
    ...(typeof it.skill === "string" && it.skill.trim() ? { skill: it.skill.trim() } : {}),
    ...(typeof it.model === "string" && it.model.trim() ? { model: it.model.trim() } : {}),
    ...(it.retries === undefined ? {} : { retries: Math.min(5, Math.max(0, Math.trunc(Number(it.retries)) || 0)) }),
    jobs: list(it.workers).map(job),
  };
}

/** The plan a draft describes, its defaults filled in. Throws with what is missing, in words for the developer. */
export function planOf(value: unknown): Plan {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The plan is not in the expected form.");
  const it = value as Record<string, unknown>;
  const kind = it.kind;
  if (kind !== "goal" && kind !== "workers" && kind !== "workflow") throw new Error("The kind of run is missing.");
  const limits = (it.limits ?? {}) as Record<string, unknown>;
  const blank = blankPlan(kind);
  const criteria = list(it.criteria).filter((line): line is string => typeof line === "string" && !!line.trim()).map(line => line.trim().replace(/\s*\n\s*/g, " "));
  if (kind === "goal" && !criteria.length) throw new Error("The goal has no result that can be checked.");
  const steps = list(it.steps), workers = list(it.workers);
  if (kind === "workflow" && !steps.length) throw new Error("The workflow has no steps.");
  if (kind === "workers" && (!workers.length || workers.length > 4)) throw new Error("Delegation takes one to four workers.");
  return {
    ...blank,
    name: (str(it.name, "The name", false) || blank.name).slice(0, 80),
    request: str(it.goal, "What the run should achieve"),
    criteria: criteria.join("\n"),
    ...(kind === "goal" ? { tokenLimit: whole(it.tokens, DEFAULT_GOAL_TOKENS, Number.MAX_SAFE_INTEGER) }
      : { minutes: whole(limits.minutes, blank.minutes!, 1440), requests: whole(limits.requests, blank.requests!, 1000) }),
    steps: kind === "workflow" ? steps.map(stage) : [{ ...blank.steps[0]!, jobs: workers.map(job) }],
  };
}

/** A reply's plan: the words before and after it, and the plan or why it cannot be used. `open`: the block is still being written. */
export type PlanReply = { before: string; after: string; plan?: Plan; problem?: string; open?: true };

/** The last plan block in a reply; undefined when it has none. */
export function planIn(text: string): PlanReply | undefined {
  const start = text.lastIndexOf("```" + PLAN_FENCE);
  if (start < 0 || (start > 0 && text[start - 1] !== "\n")) return undefined;
  const from = text.indexOf("\n", start);
  const end = from < 0 ? -1 : text.indexOf("\n```", from);
  const before = text.slice(0, start).trimEnd();
  if (from < 0 || end < 0) return { before, after: "", open: true };
  const after = text.slice(end + 4).trim();
  try {
    return { before, after, plan: planOf(JSON.parse(text.slice(from, end))) };
  } catch (error) {
    return { before, after, problem: error instanceof SyntaxError ? "The plan is not in the expected form." : (error as Error).message };
  }
}

/** The workflow named, whatever its case: the developer's saved ones first, then the project's, then the built-in. */
export function findTemplate(name: string, saved: readonly Plan[], project: readonly Plan[]): Plan | undefined {
  const wanted = name.trim().toLowerCase();
  return [...saved, ...project, ...templates].find(plan => plan.name.toLowerCase() === wanted);
}
