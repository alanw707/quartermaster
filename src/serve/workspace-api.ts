import { existsSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { makesDefaultFolder } from "../project-home.ts";
import { loadSettings } from "../settings.ts";
import { readEvents, type SessionEvent } from "../record.ts";
import { asOp } from "../tools/file-op.ts";
import {
  createWorktree,
  GitFailed,
  gitInfo,
  isInside,
  leftoversText,
  nothingLeft,
  recordedWorktree,
  removeWorktree,
  samePath,
  shortIdOf,
  worktreeLeftovers,
  type GitInfo,
  type SessionWorktree,
} from "../workspace.ts";
import type { LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";
import { openRecord } from "./sessions-api.ts";
import { folderProblem } from "./start-api.ts";

/**
 * Where a session works: its folder, or a new worktree of it (milestone eight, ticket 07; `src/workspace.ts`).
 *
 *   GET  /api/work-in?cwd=                  { git, workIn, reason, writers }: `git` the folder's git facts
 *                                           (`gitInfo`), null outside git; `workIn` the start's default, "worktree"
 *                                           when another session this core runs in the same checkout has already
 *                                           changed files (`writers`, their ids), "folder" otherwise; `reason` says why.
 *                                           `exists` is false, with a `problem` to show, when `cwd` is not a full path
 *                                           to a folder that can be opened, so the form tells it from a plain folder.
 *                                           `creates` is true for the default project folder before it is made.
 *   GET  /api/sessions/:id/worktree        { worktree: null } for a session not started in a worktree; otherwise
 *                                           { worktree: { path, branch, repo, startHead, exists, leftovers, left } }:
 *                                           `leftovers` { commits, uncommitted } (null once the folder is gone),
 *                                           `left` the same said plainly, e.g. "2 commits on qm/a1b2c3".
 *   POST /api/sessions/:id/worktree/remove  remove it, on the developer's yes: `git worktree remove`, then its
 *                                           branch → 200 { removed: path, branchRemoved }. 409 while the session
 *                                           runs or another session works in it, or when anything is left in it.
 *
 * POST /api/sessions takes `workIn: "folder" | "worktree"` (live-api.ts, `prepareWorkIn`).
 */
export function addWorkspaceRoutes(router: Router, sessions: LiveSessions): void {
  router.get("/api/work-in", async ({ url }) => {
    const cwd = url.searchParams.get("cwd") ?? "";
    const problem = folderProblem(cwd);
    // The default project folder is made at Start, so before that it is ready, not missing.
    if (problem && isAbsolute(cwd) && makesDefaultFolder(cwd, loadSettings().settings))
      return json({ git: null, workIn: "folder", reason: "", writers: [], exists: true, creates: true });
    if (problem) return json({ git: null, workIn: "folder", reason: "", writers: [], exists: false, problem });
    return json({ ...(await workInDefault(cwd, sessions)), exists: true });
  });

  router.get("/api/sessions/:id/worktree", async ({ params }) => {
    const record = await openRecord(params.id!, sessions, "history");
    const worktree = recordedWorktree(record.events);
    if (!worktree) return json({ worktree: null });
    const leftovers = await worktreeLeftovers(worktree.path, worktree.startHead);
    return json({ worktree: { ...worktree, exists: existsSync(worktree.path), leftovers: leftovers ?? null, left: leftovers ? leftoversText(leftovers, worktree.branch) : null } });
  });

  router.post("/api/sessions/:id/worktree/remove", async ({ params }) => {
    const record = await openRecord(params.id!, sessions, "history");
    const worktree = recordedWorktree(record.events);
    if (!worktree) throw new ApiError(404, `session ${record.session.id} was not started in a worktree`);
    if (record.session.status !== "ended") throw new ApiError(409, `session ${record.session.id} has not ended; remove its worktree once it has`);
    const user = sessions.list().find((live) => isInside(live.cwd, worktree.path));
    if (user) throw new ApiError(409, `session ${user.id} is working in ${worktree.path}`);
    const leftovers = await worktreeLeftovers(worktree.path, worktree.startHead);
    if (!leftovers) throw new ApiError(409, `${worktree.path} is no longer a worktree`);
    if (!nothingLeft(leftovers)) throw new ApiError(409, `the worktree is kept: ${leftoversText(leftovers, worktree.branch)} are left in it`, { leftovers });
    try {
      const current = await gitInfo(worktree.path);
      if (!current?.worktreeOf || !samePath(current.root, worktree.path) || !samePath(current.worktreeOf, worktree.repo) ||
          current.head !== worktree.startHead || current.branch !== worktree.branch) {
        throw new ApiError(409, "The checkout, branch or HEAD changed since this worktree was created. Inspect it before removing it.");
      }
      const { branchRemoved } = await removeWorktree(worktree.path, worktree.branch);
      return json({ removed: worktree.path, branchRemoved });
    } catch (error) {
      if (error instanceof GitFailed) throw new ApiError(409, error.message);
      throw error;
    }
  });
}

/**
 * Whether a session's record shows it has changed files: any `file_changed` event (milestone eight).
 * A record written before milestone eight (no `workspace` event) has none, so for it the old rule
 * stands: a successful `write` or `edit`, or any `shell` call.
 */
export function hasWritten(events: readonly SessionEvent[]): boolean {
  if (events.some((event) => event.type === "workspace")) return events.some((event) => event.type === "file_changed");
  // The tool each call ran: a `use_tool` call's inner tool (ADR-0014).
  const tools = new Map<string, string>();
  for (const event of events) {
    if (event.type === "tool_call") {
      // A `file` call (milestone 7B) as the tool its op names.
      const name = event.inner === undefined ? asOp(String(event.name), event.arguments).name : String(event.inner);
      if (name === "shell") return true;
      tools.set(String(event.toolCallId), name);
    }
    if (event.type === "tool_result") {
      const message = event.message as { toolCallId?: string; toolName?: string; isError?: boolean } | undefined;
      const name = tools.get(String(message?.toolCallId)) ?? message?.toolName;
      if ((name === "write" || name === "edit") && message?.isError === false) return true;
    }
  }
  return false;
}

export type WorkIn = "folder" | "worktree";

/** What the New session form offers for `cwd`: its git facts, and the default with its reason. */
export async function workInDefault(cwd: string, sessions: LiveSessions): Promise<{ git: GitInfo | null; workIn: WorkIn; reason: string; writers: string[] }> {
  const git = await gitInfo(cwd);
  if (!git) return { git: null, workIn: "folder", reason: "", writers: [] };
  // The running sessions in the same checkout, those that have already changed files.
  const writers: string[] = [];
  for (const live of sessions.list()) {
    if (!isInside(live.cwd, git.root)) continue;
    let events: SessionEvent[];
    try {
      events = readEvents(live.record);
    } catch {
      continue;
    }
    if (hasWritten(events)) writers.push(live.id);
  }
  if (writers.length === 0) {
    return { git, workIn: "folder", reason: "No other running session here has changed files, so this folder is the default.", writers };
  }
  const who = writers.length === 1 ? `Session ${writers[0]} is running here and has changed files` : `${writers.length} running sessions here have changed files`;
  return { git, workIn: "worktree", reason: `${who}, so a new worktree is the default: the two would otherwise write into one checkout.`, writers };
}

/**
 * Where a new session works, as the start asked (`workIn`): `cwd` itself, or
 * the same folder in a new worktree of its repository (`createWorktree`),
 * named by the session's short id. 400 for a worktree outside git.
 */
export async function prepareWorkIn(cwd: string, workIn: WorkIn, sessionId: string): Promise<{ cwd: string; worktree?: SessionWorktree }> {
  if (workIn === "folder") return { cwd };
  try {
    const git = await gitInfo(cwd, true);
    if (!git) throw new ApiError(400, `${cwd} is not in a git repository, so a session there cannot work in a worktree`);
    const worktree = await createWorktree(cwd, shortIdOf(sessionId));
    // A folder inside the checkout works in the same folder inside the worktree.
    const inside = relative(git.root, cwd);
    return { cwd: inside && !samePath(cwd, git.root) ? join(worktree.path, inside) : worktree.path, worktree };
  } catch (error) {
    if (error instanceof GitFailed) throw new ApiError(400, error.message);
    throw error;
  }
}

