import { isAbsolute, relative, resolve } from "node:path";
import { buildsOn, delegationCheckout, samePath, isInside } from "../workspace.ts";
import type { DelegationTarget, Plan } from "../studio.ts";
import { validate } from "../plan-run.ts";
import type { LiveSession, LiveSessions } from "./live-sessions.ts";
import type { SessionEvent } from "../record.ts";
import { ApiError } from "./router.ts";
import { openRecord } from "./sessions-api.ts";

export async function delegationTarget(source: LiveSession, target: LiveSession): Promise<DelegationTarget> {
  if (source.chatOnly || target.chatOnly || samePath(source.cwd, target.cwd)) throw new ApiError(400, "Choose a different project session.");
  const repo = await delegationCheckout(target.cwd).catch(error => { throw new ApiError(409, error.message); });
  return { ...repo, sourceId: source.id, sessionId: target.id, permission: target.permissionLevel };
}

/** Where the source's latest plan went, from its record, so a reopened card or app cannot send it twice. A new message asks for a new plan. */
export async function delegatedTo(sessions: LiveSessions, source: LiveSession): Promise<{ sessionId: string; root: string } | undefined> {
  const { events } = await openRecord(source.id, sessions, "history");
  const last = events.findLast(e => e.type === "desktop_delegated" || (e.type === "user_message" && !e.by));
  return last?.type === "desktop_delegated" ? { sessionId: String(last.sessionId), root: String(last.root) } : undefined;
}

/** Sources with a plan on its way, until it is recorded. */
const sending = new Set<string>();

/** The destination is a developer-selected live session, never a path from a model or template. */
export async function delegateTo(sessions: LiveSessions, source: LiveSession, target: LiveSession, data: Record<string, unknown>) {
  if (sending.has(source.id)) throw new ApiError(409, "This plan is already being sent.");
  sending.add(source.id);
  try {
    await send(sessions, source, target, data);
  } finally {
    sending.delete(source.id);
  }
}

async function send(sessions: LiveSessions, source: LiveSession, target: LiveSession, data: Record<string, unknown>) {
  const sent = await delegatedTo(sessions, source);
  if (sent) throw new ApiError(409, `This plan was already sent to ${sent.root}. Continue there.`);
  const dest = await delegationTarget(source, target);
  const confirmed = data.confirmTarget as Partial<DelegationTarget> | undefined;
  if (!confirmed || (Object.keys(dest) as (keyof DelegationTarget)[]).some(key => confirmed[key] !== dest[key])) {
    throw new ApiError(409, "The target changed. Check it and confirm again.");
  }
  if (sessions.get(source.id) !== source || sessions.get(target.id) !== target || source.busy || target.busy || target.background) {
    throw new ApiError(409, "Both sessions must still be open and idle.");
  }
  try {
    const plan = validate(data.plan as Plan);
    if (plan.kind !== "workers") throw new Error("Only standalone worker plans can target another repository.");
    const step = plan.steps[0]!;
    if (step.model) throw new Error("Choose the model in the target session instead.");
    for (const job of step.jobs) {
      job.files = job.files?.map(file => {
        const path = resolve(dest.root, file);
        if (!isInside(path, dest.root) || isAbsolute(relative(dest.root, path))) throw new Error(`File outside the selected repository: ${file}`);
        return relative(dest.root, path) || ".";
      });
    }
    target.startPlan(plan, dest);
    source.recordBetweenTurns("desktop_delegated", () => ({ sessionId: dest.sessionId, root: dest.root, branch: dest.branch, head: dest.head }));
  } catch (error) {
    throw new ApiError(400, (error as Error).message);
  }
}

export function confirmDestination(target: Pick<DelegationTarget, "sessionId" | "head"> | undefined, previewHead: string | undefined, confirmed: unknown): void {
  if (target?.head !== previewHead) throw new ApiError(409, "The destination commit changed. Preview the changes again before accepting.");
  if (target && confirmed !== target.sessionId) throw new ApiError(409, "Confirm the destination repository before accepting.");
}

export async function reviewTarget(events: readonly SessionEvent[], callId: string, id: string, cwd: string, startHead: string) {
  const assignment = events.find(e => e.type === "desktop_assignment" && e.toolCallId === callId);
  const target = assignment?.target as DelegationTarget | undefined;
  if (!target) return;
  const current = await delegationCheckout(cwd).catch(error => { throw new ApiError(409, error.message); });
  // New commits between workers are fine, but not between preview and confirmation.
  if (target.sessionId !== id || target.head !== startHead || current.root !== target.root || current.branch !== target.branch || !(await buildsOn(cwd, target.head, current.head))) {
    throw new ApiError(409, "The target branch changed or its history was rewritten. Return to the original branch before accepting.");
  }
  return { ...target, head: current.head };
}
