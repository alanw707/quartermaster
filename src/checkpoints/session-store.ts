import type { SessionEvent } from "../record.ts";
import { gitRepo } from "./git.ts";
import { CheckpointStore } from "./store.ts";

/**
 * The checkpoint store a session's changes are in: its folder's project's, as
 * the runner chose it (ADR-0021). Shared by `qm changes`/`qm restore` and the
 * app's Changes tab. A worktree removed since falls back to the `worktreeOf`
 * its `workspace` event recorded.
 */
export function sessionStore(events: readonly SessionEvent[], cwd: string): CheckpointStore {
  const workspace = events.find((event) => event.type === "workspace") as { git?: { worktreeOf?: string } } | undefined;
  return CheckpointStore.forFolder(cwd, gitRepo(cwd)?.main ?? workspace?.git?.worktreeOf);
}

/** Whether the session's folder was a git repository, as its last `workspace` event says; shell changes are tracked only there. */
export function sessionHasGit(events: readonly SessionEvent[]): boolean {
  const workspace = events.findLast((event) => event.type === "workspace");
  return workspace !== undefined && workspace.git !== undefined && workspace.git !== null;
}
