import type { Skill } from "../skills.ts";
import { walkFolder } from "../tools/walk.ts";
import { ExtensionCommandError, runExtensionCommand } from "../extensions.ts";
import type { EndReason } from "../events.ts";
import { body, runningSession } from "./live-api.ts";
import { SessionEnded, TurnRunning, type LiveSession, type LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";
import type { SlashCommand } from "./slash-command.ts";
export type { SlashCommand } from "./slash-command.ts";
import { WorkflowError } from "../runner.ts";
import { loadSettings } from "../settings.ts";
import { warmShell } from "../shell-invocation.ts";
import { chooseShell } from "../tools/index.ts";
import { folderProblem } from "./start-api.ts";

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
 *   POST /api/shell/ready { cwd? }              a message is being written, so the shell its session will use is started
 *                                               now, to be ready by the first command (`warmShell`) → 202. Runs nothing.
 *
 * The commands are one list per session (`commandsOf`): the built-in
 * ones, its extensions' (ticket 01), then its skills (ticket 06). The page renders and runs
 * whatever it holds, so milestone five's commands appear without changing the page.
 */


type Command = SlashCommand & { run(live: LiveSession, argument: string | undefined): Promise<Response> | Response };

/** A refusal for a session that has ended or is mid-turn, as the routes give it. */
function refusing<T>(run: () => T): T {
  try {
    return run();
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
  {
    name: "refresh-skills",
    description: "Reload this chat’s skill commands and model catalog",
    startsTurn: false,
    whileBusy: false,
    run(live) {
      const refreshed = refusing(() => live.refreshSkills());
      const commands = slashCommands(live);
      live.commandsChanged(commands);
      return json({ ...refreshed, commands });
    },
  },
  {
    name: "verify",
    description: "Run the project's checks and record each result (as Verify)",
    startsTurn: true,
    whileBusy: false,
    // As POST /api/sessions/:id/verify.
    run(live) {
      refusing(() => live.verify());
      return json({ checks: "started" }, 202);
    },
  },
  {
    name: "workflow",
    description: "Run a project or built-in workflow, or stop the active workflow",
    argument: "<name> [request] | stop",
    // Not marked as starting a turn: `stop` starts none. The first stage's `turn_started` marks the session busy.
    startsTurn: false,
    whileBusy: false,
    // Milestone thirteen: `<name> [request]` starts one, its first stage's turn running → 202 { turn: "started" };
    // `stop` → 200 { stopped: true }. 400 with no argument; 409 for a workflow that cannot start or stop.
    run(live, argument) {
      if (!argument) throw new ApiError(400, "name a workflow: /workflow <name> [request], or /workflow stop");
      try {
        if (argument === "stop") {
          refusing(() => live.stopWorkflow());
          return json({ stopped: true });
        }
        const [, name = "", request = ""] = /^(\S+)\s*([\s\S]*)$/.exec(argument) ?? [];
        refusing(() => live.startWorkflow(name, request));
      } catch (error) {
        if (error instanceof WorkflowError) throw new ApiError(409, error.message);
        throw error;
      }
      return json({ turn: "started" }, 202);
    },
  },
];

/**
 * A skill as a command (ticket 06): `/name args` starts a turn with the
 * skill's body expanded, as sending a message does. It takes arguments
 * whether or not it gives an `argument-hint`.
 */
function skillCommand(skill: Skill, alwaysOn: boolean): Command {
  return {
    name: skill.name,
    description: skill.description,
    argument: skill.argumentHint ?? "",
    // Its body is already in the session's system prompt (issue #101); the command still runs it as a message.
    ...(alwaysOn ? { alwaysOn: true as const } : {}),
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
 * A session's commands: Quartermaster's own, then those its extensions
 * registered at start (ticket 01), in load order, then its skills (ticket 06).
 * An extension command runs its `run` and answers 200 `{ output? }`, the text
 * it returned. A skill that a built-in or extension command has the name of is
 * not among the session's skills (the runner leaves it out, with a warning),
 * so names never repeat.
 */
function commandsOf(live: LiveSession): Command[] {
  if (live.chatOnly) return BUILTIN.filter(c => c.name === "end");
  const extensionCommands: Command[] = live.extensions.commands.map((command) => ({
    name: command.name,
    description: command.description,
    ...(command.argument !== undefined ? { argument: command.argument } : {}),
    startsTurn: false,
    whileBusy: command.whileBusy === true,
    async run(live, argument) {
      let output: string | undefined;
      try {
        output = await runExtensionCommand(command, argument, live.extensions);
      } catch (error) {
        if (error instanceof ExtensionCommandError) throw new ApiError(500, error.message);
        throw error;
      }
      return json(output === undefined ? {} : { output });
    },
  }));
  const loaded = (skill: Skill) => live.alwaysOn.some((s) => s.name === skill.name && s.path === skill.path);
  return [...BUILTIN, ...extensionCommands, ...live.skills.map((skill) => skillCommand(skill, loaded(skill)))];
}

/** The slash commands offered in a session, without how they run. */
export function slashCommands(live: LiveSession): SlashCommand[] {
  return commandsOf(live).map(({ run: _run, ...command }) => command);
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

/** The app itself, as a user of the shells kept ready: it stays one until the process exits. */
const APP = {};

/** Have the shell a session in `cwd` would use started now: as the app opens, as its window is returned to, and as a message is written. */
export function readyShell(cwd?: string): void {
  const { settings } = loadSettings(cwd);
  const shell = settings.tools.shell ? chooseShell(settings.shell) : undefined;
  if (shell && !(settings.sandbox && shell.name === "bash")) warmShell(settings.sandbox ? { ...shell, sandbox: true } : shell, APP);
}

export function addComposerRoutes(router: Router, sessions: LiveSessions): void {
  router.post("/api/shell/ready", async ({ request }) => {
    const { cwd } = await body(request);
    readyShell(typeof cwd === "string" && !folderProblem(cwd) ? cwd : undefined);
    return json({}, 202);
  });

  router.get("/api/sessions/:id/files", async ({ params, url }) => {
    const live = runningSession(sessions, params.id!);
    return json({ files: live.chatOnly ? [] : await matchingFiles(live.cwd, url.searchParams.get("prefix") ?? "") });
  });

  router.get("/api/sessions/:id/commands", ({ params }) => {
    return json({ commands: slashCommands(runningSession(sessions, params.id!)) });
  });

  router.post("/api/sessions/:id/commands/:name", async ({ request, params }) => {
    const live = runningSession(sessions, params.id!);
    const command = commandsOf(live).find((c) => c.name === params.name);
    if (!command) throw new ApiError(404, `no command "/${params.name}"`);
    const text = request.headers.get("content-length") === "0" ? {} : await body(request);
    const argument = typeof text.argument === "string" && text.argument.trim() ? text.argument.trim() : undefined;
    if (argument !== undefined && command.argument === undefined) throw new ApiError(400, `/${command.name} takes nothing after it`);
    if (!command.whileBusy && live.busy) throw new ApiError(409, `/${command.name} waits until the running turn ends`);
    return command.run(live, argument);
  });
}
