import type { Skill } from "../skills.ts";
import { walkFolder } from "../tools/walk.ts";
import type { EndReason } from "../events.ts";
import { body, runningSession } from "./live-api.ts";
import { SessionEnded, TurnRunning, type LiveSession, type LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * What the app's composer asks of the core (milestone four, ticket 10):
 *
 *   GET  /api/sessions/:id/files?prefix=        up to 50 paths in the session's folder matching `prefix`, for `@`
 *                                               completion → { files: string[] }: relative, with `/`, folders ending
 *                                               in `/`; `.gitignore`d entries and `.git/` left out. 404 when not running.
 *   GET  /api/sessions/:id/commands             the slash commands the composer offers → { commands: SlashCommand[] }
 *   POST /api/sessions/:id/commands/:name       run one: { argument? } → what the command's own route answers
 *                                               (`/handoff` → 202 { handoff: "drafting" }, `/end` → 200 { id, reason },
 *                                               a skill → 202 { turn: "started" }, as sending a message does);
 *                                               404 for an unknown command or a session not running, 409 while a turn
 *                                               runs for a command that waits for it, 400 for an argument to a command
 *                                               that takes none.
 *
 * The commands are one list per session (`sessionCommands`): the built-in
 * ones, then the session's skills (ticket 06). The page renders and runs
 * whatever it holds, so milestone five's commands appear without changing the page.
 */

/** A slash command as the page sees it. */
export type SlashCommand = {
  /** Typed as `/name`. */
  name: string;
  /** One line for the completion menu. */
  description: string;
  /** What follows the name, if anything (shown in the menu); absent for a command that takes nothing. */
  argument?: string;
  /** Running it starts a turn (as drafting a Handoff does): the composer shows a turn running at once. */
  startsTurn: boolean;
  /** It may run while a turn runs (as ending does); otherwise it waits, as Send does. */
  whileBusy: boolean;
  /** Running it sends the developer's message, as a skill does (ticket 06): the page shows what was typed, as Send does. */
  sendsMessage?: boolean;
};

type Command = SlashCommand & { run(live: LiveSession, argument: string | undefined): Promise<Response> | Response };

/** A refusal for a session that has ended or is mid-turn, as the routes give it. */
function refusing(run: () => void): void {
  try {
    run();
  } catch (error) {
    if (error instanceof SessionEnded || error instanceof TurnRunning) throw new ApiError(409, error.message);
    throw error;
  }
}

/** The built-in commands. Each does exactly what its button's route does. */
const BUILTIN: Command[] = [
  {
    name: "handoff",
    description: "Draft a Handoff for a new session to carry on from (as Hand off)",
    startsTurn: true,
    whileBusy: false,
    // As POST /api/sessions/:id/handoff.
    run(live) {
      refusing(() => live.requestHandoff());
      return json({ handoff: "drafting" }, 202);
    },
  },
  {
    name: "end",
    description: "End the session (as End session)",
    startsTurn: false,
    whileBusy: true,
    // As POST /api/sessions/:id/end.
    async run(live) {
      const reason: EndReason = "user_exit";
      await live.end(reason);
      return json({ id: live.id, reason });
    },
  },
];

/**
 * A skill as a command (ticket 06): `/name args` starts a turn with the
 * skill's body expanded, as sending a message does. It takes arguments
 * whether or not it gives an `argument-hint`.
 */
function skillCommand(skill: Skill): Command {
  return {
    name: skill.name,
    description: skill.description,
    argument: skill.argumentHint ?? "",
    startsTurn: true,
    whileBusy: false,
    sendsMessage: true,
    run(live, argument) {
      refusing(() => live.runSkill(skill.name, argument ?? ""));
      return json({ turn: "started" }, 202);
    },
  };
}

/**
 * The commands of one session, in menu order: the built-in ones, then its
 * skills. A skill a built-in has the name of is not among the session's
 * skills (the runner leaves it out, with a warning), so names never repeat.
 */
export function sessionCommands(live: LiveSession): Command[] {
  return [...BUILTIN, ...live.skills.map(skillCommand)];
}

/** The slash commands offered in a session, without how they run. */
export function slashCommands(live: LiveSession): SlashCommand[] {
  return sessionCommands(live).map(({ run: _run, ...command }) => command);
}

/** At most this many paths are answered. */
export const FILES_LIMIT = 50;
/** A walk stops after this many entries, so a huge folder answers quickly with what it met. */
const WALK_LIMIT = 20_000;

/**
 * Paths in `root` matching `prefix`, best first: case is ignored, `\` reads
 * as `/`, and a path whose start matches comes before one whose name does,
 * then one that holds it anywhere; within each, shallower first, then in
 * path order. An empty prefix gives the folder's own entries first.
 */
export async function matchingFiles(root: string, prefix: string, limit = FILES_LIMIT): Promise<string[]> {
  const wanted = prefix.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  const buckets: { path: string; depth: number }[][] = [[], [], []];
  let seen = 0;
  await walkFolder(root, "", (entry) => {
    if (++seen > WALK_LIMIT) return false;
    const path = entry.kind === "file" ? entry.path : `${entry.path}/`;
    const lower = path.toLowerCase();
    const name = lower.slice(lower.lastIndexOf("/", lower.length - 2) + 1);
    const bucket = lower.startsWith(wanted) ? 0 : name.startsWith(wanted) ? 1 : lower.includes(wanted) ? 2 : -1;
    if (bucket >= 0) buckets[bucket]!.push({ path, depth: path.split("/").filter(Boolean).length });
  });
  const ordered = buckets.flatMap((bucket) => bucket.sort((a, b) => a.depth - b.depth || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)));
  return ordered.slice(0, limit).map((match) => match.path);
}

export function addComposerRoutes(router: Router, sessions: LiveSessions): void {
  router.get("/api/sessions/:id/files", async ({ params, url }) => {
    const live = runningSession(sessions, params.id!);
    return json({ files: await matchingFiles(live.cwd, url.searchParams.get("prefix") ?? "") });
  });

  router.get("/api/sessions/:id/commands", ({ params }) => {
    return json({ commands: slashCommands(runningSession(sessions, params.id!)) });
  });

  router.post("/api/sessions/:id/commands/:name", async ({ request, params }) => {
    const live = runningSession(sessions, params.id!);
    const command = sessionCommands(live).find((c) => c.name === params.name);
    if (!command) throw new ApiError(404, `no command "/${params.name}"`);
    const text = request.headers.get("content-length") === "0" ? {} : await body(request);
    const argument = typeof text.argument === "string" && text.argument.trim() ? text.argument.trim() : undefined;
    if (argument !== undefined && command.argument === undefined) throw new ApiError(400, `/${command.name} takes nothing after it`);
    if (!command.whileBusy && live.busy) throw new ApiError(409, `/${command.name} waits until the running turn ends`);
    return command.run(live, argument);
  });
}
