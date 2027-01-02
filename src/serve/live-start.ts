import { loadSettings } from "../settings.ts";
import { makesDefaultFolder } from "../project-home.ts";
import { openRecord } from "./sessions-api.ts";
import { mkdirSync } from "node:fs";
import { isAbsolute } from "node:path";
import { newSessionId } from "../record.ts";
import { gitInfo, removeWorktree } from "../workspace.ts";
import { prepareWorkIn, workInDefault } from "./workspace-api.ts";
import { connect } from "../gateway.ts";
import { startOptions, type LiveSession, type LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";
import { CannotContinue } from "../continue.ts";
import { withStartChoice } from "../model-switch.ts";
import { body, checkSettings, refusedAs400, checkChoice, reachProvider, liveEntry } from "./live-contract.ts";
import { isBot } from "../bots.ts";

export function addStartRoutes(router: Router, sessions: LiveSessions): void {
  router.post("/api/sessions", async ({ request }) => {
    const { provider, model, cwd, permissionLevel, workIn, ...rest } = await body(request);
    if (rest.mode !== undefined && rest.mode !== "lead") throw new ApiError(400, "Unknown session mode");
    if (rest.mode === "lead" && rest.bot !== undefined && rest.bot !== "quartermaster")
      throw new ApiError(400, "A lead uses Quartermaster");
    const bot = rest.mode === "lead" ? "quartermaster" : rest.bot;
    if (bot !== undefined && !isBot(bot)) throw new ApiError(400, "Unknown bot");
    const fromChat = rest.fromChat;
    if (fromChat !== undefined) {
      if (typeof fromChat !== "string" || !fromChat) throw new ApiError(400, "Invalid chat source");
      const source = await openRecord(fromChat, sessions, "history");
      if (source.session.id !== fromChat || !source.events[0]?.chatOnly) throw new ApiError(400, "Expected a chat source");
    }
    const makesFolder = typeof cwd === "string" && isAbsolute(cwd) && makesDefaultFolder(cwd, loadSettings().settings);
    const settings = checkSettings({ provider, model, cwd, permissionLevel }, true, makesFolder);
    const { thinking, contextWindow } = checkChoice(rest);
    if (workIn !== undefined && workIn !== "folder" && workIn !== "worktree") throw new ApiError(400, 'work in "folder" or "worktree"');
    const reached = await reachProvider(() => connect(settings.provider!, settings.model!));
    // A thinking level and context window chosen at start (ADR-0018), as a switch would choose them.
    const connection = refusedAs400(() => withStartChoice(reached, { thinking, contextWindow }));
    // The default project folder too is made only now, so a start that is refused leaves none behind.
    if (makesFolder) {
      try {
        mkdirSync(settings.cwd!, { recursive: true });
      } catch (error) {
        throw new ApiError(400, `the default project folder ${settings.cwd} could not be made: ${(error as Error).message}`);
      }
    }
    // The worktree (ticket 07) is made once the provider is reached, named by the session's id.
    const sessionId = newSessionId();
    // A writer may have appeared since the form was opened. Do not override an explicit choice.
    const target = workIn ?? (await workInDefault(settings.cwd!, sessions)).workIn;
    const place = await prepareWorkIn(settings.cwd!, target, sessionId);
    let live: LiveSession;
    try {
      const prepared = await startOptions(connection, place.cwd, settings.permissionLevel!, thinking, { sessionId, ...(place.worktree ? { worktree: place.worktree } : {}) });
      if (bot) prepared.settings.bot = bot;
      if (rest.mode === "lead" && prepared.settings.settings.tools.shell) {
        prepared.settings.setupShell = await gitInfo(place.cwd, true).then(info => !info?.head, () => false);
      }
      live = sessions.start(prepared);
    } catch (error) {
      // A start that failed leaves no empty worktree behind: nothing has worked in it yet.
      if (place.worktree) await removeWorktree(place.worktree.path, place.worktree.branch).catch(() => {});
      throw error;
    }
    if (fromChat) live.recordBetweenTurns("chat_link", () => ({ source: fromChat }));
    return json({ id: live.id, record: live.record, session: liveEntry(live) }, 201);
  });

  router.post("/api/sessions/:id/continue", async ({ params }) => {
    const id = params.id!;
    // A session id is letters, digits and dashes; anything else (a path) is no session.
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new ApiError(404, `no session "${id}"`);
    try {
      const live = await reachProvider(() => sessions.continueSession(id));
      return json({ id: live.id, record: live.record, session: liveEntry(live) }, 201);
    } catch (error) {
      if (!(error instanceof CannotContinue)) throw error;
      const status = { unknown: 404, running: 409, handoff: 409, damaged: 422 }[error.reason];
      throw new ApiError(status, error.message, { reason: error.reason, ...(error.handoff ? { handoff: error.handoff } : {}) });
    }
  });
}
