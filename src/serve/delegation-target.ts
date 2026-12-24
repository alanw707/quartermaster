import { isAbsolute, relative, resolve } from "node:path";
import { delegationCheckout, samePath, isInside } from "../workspace.ts";
import type { DelegationTarget, Plan } from "../studio.ts";
import { validate } from "../plan-run.ts";
import type { LiveSession, LiveSessions } from "./live-sessions.ts";
import type { SessionEvent } from "../record.ts";
import { ApiError } from "./router.ts";

export async function delegationTarget(source: LiveSession, target: LiveSession): Promise<DelegationTarget> {
  if (source.chatOnly || target.chatOnly || samePath(source.cwd, target.cwd)) throw new ApiError(400, "Choose a different project session.");
  const repo = await delegationCheckout(target.cwd).catch(error => { throw new ApiError(409, error.message); });
  return { ...repo, sourceId: source.id, sessionId: target.id, permission: target.permissionLevel };
}

/** The destination is a developer-selected live session, never a path from a model or template. */
export async function delegateTo(sessions: LiveSessions, source: LiveSession, target: LiveSession, data: Record<string, unknown>) {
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
  } catch (error) {
    throw new ApiError(400, (error as Error).message);
  }
}

export async function reviewTarget(events: readonly SessionEvent[], callId: string, id: string, cwd: string, startHead: string) {
  const assignment = events.find(e => e.type === "desktop_assignment" && e.toolCallId === callId);
  const target = assignment?.target as DelegationTarget | undefined;
  if (!target) return;
  const current = await delegationCheckout(cwd).catch(error => { throw new ApiError(409, error.message); });
  if (target.sessionId !== id || target.head !== startHead || current.root !== target.root || current.head !== target.head || current.branch !== target.branch) {
    throw new ApiError(409, "The target branch or commit changed. Return to the original checkout before accepting.");
  }
  return target;
}
