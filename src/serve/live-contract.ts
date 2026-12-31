import { existsSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { cliText } from "../cli-output.ts";
import type { exchange } from "../exchange.ts";
import type { RunnerEvent } from "../events.ts";
import { GatewayError, isProvider, PROVIDERS, type ProviderName } from "../gateway.ts";
import { isPermissionLevel, PERMISSION_LEVELS, type PermissionLevel } from "../permissions.ts";
import { type HandoffEvent, type LiveSession, type LiveSessions, type StreamEvent } from "./live-sessions.ts";
import { ApiError, json } from "./router.ts";
import { ChoiceRefused } from "../model-switch.ts";
import { isThinkingSetting, THINKING_LEVELS, type ThinkingSetting } from "../settings.ts";

/** The `login` command named in a "not logged in" message, e.g. `qm login copilot`. */
export function loginCommand(message: string): string | undefined {
  return /Run: (qm login \S+)/.exec(message)?.[1];
}

/** A request's JSON object body; 400 when it is not JSON or not an object. */
export async function body(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new ApiError(400, "the request body is not JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ApiError(400, "the request body is not a JSON object");
  return parsed as Record<string, unknown>;
}

/** A session's settings as a client gives them. */
export type Settings = { provider?: ProviderName; model?: string; cwd?: string; permissionLevel?: PermissionLevel };

/**
 * Check the settings a session is started with: each must be given when
 * `required`, otherwise only those present are checked. 400 for any that
 * will not do; the folder must be named by its full path and exist.
 */
export function checkSettings(fields: Record<string, unknown>, required: boolean, makesFolder = false): Settings {
  const { provider, model, cwd, permissionLevel } = fields;
  const given = (value: unknown) => required || value !== undefined;
  if (given(provider) && (typeof provider !== "string" || !isProvider(provider))) throw new ApiError(400, `name a provider: ${PROVIDERS.join(", ")}`);
  if (given(model) && (typeof model !== "string" || model.length === 0)) throw new ApiError(400, "name a model");
  if (given(permissionLevel) && (typeof permissionLevel !== "string" || !isPermissionLevel(permissionLevel))) {
    throw new ApiError(400, `name a permission level: ${PERMISSION_LEVELS.join(", ")}`);
  }
  if (given(cwd)) {
    if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new ApiError(400, "name the project folder by its full path");
    if (!makesFolder && (!existsSync(cwd) || !statSync(cwd).isDirectory())) throw new ApiError(400, `the folder ${cwd} does not exist`);
  }
  return {
    ...(provider !== undefined ? { provider: provider as ProviderName } : {}),
    ...(model !== undefined ? { model: model as string } : {}),
    ...(cwd !== undefined ? { cwd: cwd as string } : {}),
    ...(permissionLevel !== undefined ? { permissionLevel: permissionLevel as PermissionLevel } : {}),
  };
}

/** A start choice the model does not offer is the client's mistake: 400 with the reason. `choose` may be async. */
export function refusedAs400<T>(choose: () => T): T {
  const refuse = (error: unknown): never => {
    throw error instanceof ChoiceRefused ? new ApiError(400, error.message) : error;
  };
  try {
    const chosen = choose();
    return chosen instanceof Promise ? (chosen.catch(refuse) as T) : chosen;
  } catch (error) {
    return refuse(error);
  }
}

/**
 * A thinking level and context window as a client gives them, at start or at a switch (ADR-0018):
 * each optional; 400 for one that is not a level or not a whole number of tokens. Whether the
 * model offers it is checked once the model is reached.
 */
export function checkChoice(fields: Record<string, unknown>): { thinking?: ThinkingSetting; contextWindow?: number } {
  const { thinking, contextWindow } = fields;
  if (thinking !== undefined && !isThinkingSetting(thinking)) throw new ApiError(400, `name a thinking level: ${THINKING_LEVELS.join(", ")}`);
  if (contextWindow !== undefined && !(typeof contextWindow === "number" && Number.isInteger(contextWindow) && contextWindow > 0)) {
    throw new ApiError(400, "give the context window as a whole number of tokens");
  }
  return { ...(thinking !== undefined ? { thinking } : {}), ...(contextWindow !== undefined ? { contextWindow } : {}) };
}

/**
 * Run `reach`, which connects to a provider, answering a `GatewayError`:
 * 409 with the `login` command when one is named, 400 otherwise. Nothing is
 * recorded when it is refused.
 */
export async function reachProvider<T>(reach: () => Promise<T>): Promise<T> {
  try {
    return await reach();
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    const login = loginCommand(error.message);
    throw new ApiError(login ? 409 : 400, error.message, login ? { login } : {});
  }
}

/**
 * Runner events sent without their `cli` text: the app draws them from their own
 * fields (a streamed reply, a tool card, a progress figure), never as a line, and
 * they are most of a turn's events.
 */
const QUIET = ["text_delta", "thinking_start", "thinking_delta", "tool_call", "tool_result", "tool_output", "usage_progress", "worker_activity", "background_jobs"] as const;
type QuietType = (typeof QUIET)[number];
const quiet = new Set<string>(QUIET);

/** What the API says about a running session. */
export type LiveWireEvent = Exclude<StreamEvent, RunnerEvent> |
  Extract<RunnerEvent, { type: QuietType }> |
  (Exclude<RunnerEvent, { type: QuietType }> & { cli: ReturnType<typeof cliText>; text?: string; activeChecks?: LiveSession["activeChecks"] }) | {
  type: "stream_opened";
  session: ReturnType<typeof liveEntry>;
  exchange: ReturnType<typeof exchange>;
  replying: string;
};

export function liveEntry(live: LiveSession) {
  const backgroundJobs = live.backgroundJobs;
  return {
    id: live.id,
    record: live.record,
    provider: live.provider,
    model: live.model,
    cwd: live.cwd,
    ...(live.chatOnly ? { chatOnly: true } : {}),
    permissionLevel: live.permissionLevel,
    busy: live.busy,
    ...(live.turnStartedAt !== undefined ? { turnStartedAt: live.turnStartedAt } : {}),
    ...(live.runProgress ? { desktopRun: live.runProgress } : {}),
    // The permission prompt waiting for an answer, if any.
    ...(live.pendingPrompt ? { permission: live.pendingPrompt } : {}),
    // A reached budget's question waiting for an answer (milestone twelve, ticket 03), if any.
    ...(live.pendingBudget ? { budget: live.pendingBudget } : {}),
    // A Handoff being drafted, or a drafting failure waiting for the developer's choice (ticket 07).
    ...(live.pendingHandoff ? { pendingHandoff: live.pendingHandoff } : {}),
    // The messages queued for the running turn (milestone five, ticket 05).
    queue: live.queued,
    ...(live.activeChecks ? { activeChecks: live.activeChecks } : {}),
    ...(backgroundJobs?.length ? { backgroundJobs } : {}),
    // A workflow gate waiting for the developer's approval (milestone thirteen), if any.
    ...(live.pendingGate ? { gate: live.pendingGate } : {}),
    // The extensions' dialogs waiting for an answer (ticket 04), if any.
    ...(live.pendingDialogs.length > 0 ? { dialogs: live.pendingDialogs } : {}),
    // Every question waiting, each with the id its answer names (#11), if any.
    ...(live.pendingQuestions.length > 0 ? { questions: live.pendingQuestions } : {}),
    // The model, thinking level and context limit in effect, with what the model offers (ADR-0018).
    modelChoice: live.modelChoice,
    // The workers its `delegate` call runs now (milestone ten, ticket 05), if any.
    ...(live.workers.length > 0 ? { workers: live.workers } : {}),
  };
}

/** The session this core is running with this id; 404 when it is not running. */
export function runningSession(sessions: LiveSessions, id: string): LiveSession {
  const live = sessions.get(id);
  if (!live) throw new ApiError(404, `no running session "${id}"`);
  return live;
}

/** Each event as it is sent, made once however many streams hear it. */
const wired = new WeakMap<StreamEvent, LiveWireEvent>();

/** A stream event as the API sends it: a runner event the app shows as a line with its `cli` text. */
export function wireEvent(event: StreamEvent, live: LiveSession): LiveWireEvent {
  const known = wired.get(event);
  if (known) return known;
  let sent: LiveWireEvent;
  if (event.type === "commands_changed" || event.type === "desktop_progress" || event.type === "session_ended" || event.type === "verdict_changed" || isHandoffEvent(event)) sent = event;
  else if (quiet.has(event.type)) sent = event as LiveWireEvent;
  else {
    const runner = event as Exclude<RunnerEvent, { type: QuietType }>;
    const cli = cliText(runner);
    if (runner.type === "checks_started" || runner.type === "check_run") sent = { ...runner, cli, activeChecks: live.activeChecks };
    else sent = runner.type === "turn_usage" ? { ...runner, cli, text: cli.err } : { ...runner, cli };
  }
  wired.set(event, sent);
  return sent;
}

/** Whether a stream event is one of a session's Handoff events, sent as it is. */
function isHandoffEvent(event: StreamEvent): event is HandoffEvent {
  return event.type.startsWith("handoff_");
}
