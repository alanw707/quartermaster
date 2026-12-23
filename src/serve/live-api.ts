import { liveChannels } from "./live-channels.ts";
import { loadSettings } from "../settings.ts";
import { makesDefaultFolder } from "../project-home.ts";
import { openRecord } from "./sessions-api.ts";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { cliText } from "../cli-output.ts";
import type { exchange } from "../exchange.ts";
import { newSessionId } from "../record.ts";
import { removeWorktree } from "../workspace.ts";
import { prepareWorkIn, workInDefault } from "./workspace-api.ts";
import type { EndReason, RunnerEvent } from "../events.ts";
import { connect, GatewayError, isProvider, PROVIDERS, type ProviderName } from "../gateway.ts";
import { isPermissionLevel, PERMISSION_LEVELS, type PermissionLevel } from "../permissions.ts";
import { ruleProblem } from "../permission-rules.ts";
import {
  NoBudgetQuestion,
  PromptAlreadyDecided,
  SessionEnded,
  startOptions,
  TurnRunning,
  UnknownPrompt,
  type HandoffEvent,
  type LiveSession,
  type LiveSessions,
  type StreamEvent,
} from "./live-sessions.ts";
import { library, saveTemplate } from "./studio.ts";
import type { Plan } from "../studio.ts";
import { ApiError, json, type Router } from "./router.ts";
import { AnswerDoesNotFit, DialogAlreadyAnswered, UnknownDialog } from "../dialogs.ts";
import { CannotContinue } from "../continue.ts";
import { SwitchRefused, WorkflowError } from "../runner.ts";
import { MAX_CHAT_IMAGES, normalizeChatImages } from "../chat-image.ts";
import { ChoiceRefused, withStartChoice } from "../model-switch.ts";
import { isThinkingSetting, THINKING_LEVELS, type ThinkingSetting } from "../settings.ts";
import { OBJECTIVES, type Objective, resolveModel, type SwitchReason } from "../model-roles.ts";

/**
 * Running sessions (ticket 04):
 *
 *   POST /api/sessions                   start one: { provider, model, cwd, permissionLevel, thinking?, contextWindow?, workIn? } → 201 { id, record, session };
 *                                        `thinking` and `contextWindow` as for a switch (below), checked the same way;
 *                                        `workIn` "folder" or "worktree" (default determined by active writers): a new worktree of cwd's repository,
 *                                        on a branch of its own, that the session works in (ticket 07, workspace-api.ts);
 *                                        400 for a worktree outside git
 *   GET  /api/sessions/:id/events        its event stream, newline-delimited JSON: first `{ type: "stream_opened", session, exchange, replying }`
 *                                        (the exchange so far, from the record),
 *                                        then each `StreamEvent` from now on (nothing is replayed), ending with `session_ended`;
 *                                        each runner event the app shows as a line also carries `cli: { out, err }`, what `qm run`
 *                                        prints for it (`cliText`); the streaming and card events (`QUIET`) do not.
 *                                        `turn_usage` carries `text`, the usage lines alone
 *   POST /api/sessions/:id/messages      send a message: { text?, image? } → 202 { turn: "started" }; 409 while a turn runs
 *   POST /api/sessions/:id/end           end it (`user_exit`) → 200 { id, reason }
 *
 * Continuing an ended session (milestone four, ticket 06; `continueSession` in continue.ts):
 *
 *   POST /api/sessions/:id/continue      continue it in its own record, on its recorded settings → 201 { id, record, session },
 *                                        as POST /api/sessions answers; it then waits for a message. Refusals carry
 *                                        `reason`: 404 "unknown"; 409 "running" (this core or another runs it, or it
 *                                        never ended); 409 "handoff" with `handoff: { sessionId, startedSessionId }` (it
 *                                        goes on through its Handoff, POST /api/sessions/:id/handoff/start); 422 "damaged";
 *                                        409 with `login` when the provider is not logged in.
 *
 * The stream also carries a session's Handoff events (`HandoffEvent`, ticket 07; see handoff-api.ts) as they are.
 *
 * Permission prompts and interrupts (ticket 05):
 *
 *   POST /api/sessions/:id/permissions/:toolCallId   answer the waiting prompt: { answer: "allow" | "deny" | "always", prefix? } → 200 { toolCallId, answer, prefix? };
 *                                                    404 for a prompt never asked, 409 for one already decided.
 *                                                    "always" allows the call and saves a rule in the project's
 *                                                    .quartermaster/permissions.json (ticket 04): for a shell call, for
 *                                                    commands starting with `prefix` (default: the first word or two);
 *                                                    400 for a prefix with anything else or one that chains commands.
 *                                                    The rule saved is in `permission_decided.saved`.
 *   POST /api/sessions/:id/budget                    answer a reached budget's question (milestone twelve, ticket 03, `budget_asked` on the
 *                                                    stream, `stream_opened.session.budget` while it waits): { answer: "raise", by } raises it
 *                                                    by `by` in its unit, { answer: "stop" } stops the tree's turns → 200; 409 when none waits.
 *                                                    `questionId` (optional, `budget_asked.questionId`) names the question
 *                                                    answered: 409 when it is not the one waiting.
 *                                                    The decision follows on the stream as `budget_decided`.
 *   POST /api/sessions/:id/interrupt                 stop the running turn, or the checks running, as Ctrl+C does → 200 { outcome: "interrupted" | "already" | "idle" }
 *   POST /api/sessions/:id/workers/:workerId/cancel  cancel a worker the session's `delegate` call runs (milestone ten, ticket 05) → 200 { workerId, outcome: "cancelled" | "already" };
 *                                                    404 for no such running worker. It stops as an interrupt stops a turn, keeps its
 *                                                    worktree and record, ends `session_end { reason: "cancelled" }`, and the chief's
 *                                                    result says it was cancelled, with what it had. Told on the stream as `worker_ended`.
 *
 * A worker's permission prompts come on its chief's stream, `permission_asked` with `worker: { id, job }`, and are answered
 * with the chief's permissions route. `worker_started` and `worker_ended` tell its start and end; the workers running
 * when a stream opens are in `stream_opened.session.workers`.
 *   POST /api/sessions/:id/verify                    run the checks (milestone nine), as /verify does → 202 { checks: "started" }; 409 while a turn runs.
 *                                                    Told on the stream as `checks_started`, `check_run` each, `checks_ended` with the verdict.
 *
 * A prompt waiting when a stream opens is in `stream_opened.session.permission`.
 *
 * Workflow gates (milestone thirteen, ticket 04): a stage waiting for the developer's approval comes on the stream as
 * `workflow_stage` with `status: "awaiting_approval"`, `approval: "pending"`; one waiting when a stream opens is in
 * `stream_opened.session.gate`. Only this route answers it: no tool, message or skill can.
 *
 *   POST /api/sessions/:id/workflow/gate             { stage, decision: "approve" | "reject" } → 200 { stage, decision }; recorded as
 *                                                    `workflow_gate { decision, by: "developer", via: "app" }` and told on the stream.
 *                                                    Approved, the next stage's turn starts. 400 for another decision; 409 when no gate
 *                                                    waits, the one waiting is another stage's, or a turn runs.
 *
 * Dialogs (milestone five, ticket 04; dialogs.ts): an extension's `ui.confirm`, `ui.select` and `ui.input`
 * come on the stream as `dialog_asked { dialogId, by, kind, title, message? | options | placeholder? }`,
 * `ui.notify` as `notified { by, message, level }`.
 *
 *   POST /api/sessions/:id/dialogs/:dialogId          answer it: { answer } → 200 { dialogId, answer }; `answer` left out
 *                                                    answers none (Cancel). 400 for an answer that does not fit (confirm
 *                                                    true or false, select one of its options, input text); 404 for a
 *                                                    dialog never asked; 409 for one already answered or ended.
 *                                                    The answer recorded follows on the stream as `dialog_answered`.
 *
 * Dialogs waiting when a stream opens are in `stream_opened.session.dialogs`; one still open when the
 * session ends answers undefined (`dialog_answered` with `ended: true`).
 *
 * Switching model mid-session (ADR-0018):
 *
 *   POST /api/sessions/:id/model         { provider, model, thinking?, contextWindow? } or { role, thinking?, contextWindow? }
 *                                        (milestone twelve: a role the session's settings map, through the pin; recorded
 *                                        with `reason: { kind: "role", role }`, else `{ kind: "developer" }`) → 200 { session }, the session as
 *                                        `liveEntry` gives it, `modelChoice` the new one. From the next message on, requests
 *                                        go to that model, with that thinking level (one of the model's `thinkingLevels`;
 *                                        left out, the current level as near as the model allows) and measured against
 *                                        that context window in tokens (one of its `contextWindows`; left out, its default).
 *                                        Recorded as `model_changed`, told on the stream as `model_changed`. 400 for a
 *                                        provider, model, level or window that will not do; 409 while a turn runs (switch
 *                                        once it has ended), and with `login` when the provider is not logged in.
 *                                        GET /api/providers/:name/models lists each model's levels and windows.
 */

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
function wireEvent(event: StreamEvent, live: LiveSession): LiveWireEvent {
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

export function addLiveRoutes(router: Router, sessions: LiveSessions): void {
  const running = (id: string) => runningSession(sessions, id);
  router.get("/api/templates", () => json(library()));
  router.get("/api/sessions/:id/templates", ({ params }) => {
    const live = running(params.id!);
    if (live.chatOnly) throw new ApiError(400, "Chat has no project templates");
    return json({ ...library(live.cwd), budgets: live.budgets, skills: live.skills.map((s) => s.name) });
  });
  router.post("/api/templates", async ({ request }) => {
    const data = await body(request);
    try {
      saveTemplate(data.plan as Plan, data.replace === true);
    } catch (e) {
      throw new ApiError(400, (e as Error).message);
    }
    return json({ saved: true });
  });
  router.post("/api/sessions/:id/plan", async ({ params, request }) => {
    const { kind, name, request: words } = await body(request);
    if (kind !== "goal" && kind !== "workers" && kind !== "workflow") throw new ApiError(400, "Choose a goal, delegation or a workflow.");
    if (name !== undefined && typeof name !== "string") throw new ApiError(400, "Name a workflow.");
    if (typeof words !== "string" || words.length > 12000) throw new ApiError(400, "Shorten the message to 12,000 characters.");
    try {
      running(params.id!).planRun({ kind, ...(name ? { name } : {}) }, words);
    } catch (e) {
      throw e instanceof ApiError ? e : new ApiError(e instanceof TurnRunning ? 409 : 400, (e as Error).message);
    }
    return json({ turn: "started" }, 202);
  });
  router.get("/api/sessions/:id/run", ({ params }) => {
    const live = running(params.id!);
    return json({ desktopRun: live.runProgress, busy: live.busy });
  });
  router.post("/api/sessions/:id/run", async ({ params, request }) => {
    const data = await body(request);
    const live = running(params.id!);
    try {
      if (live.chatOnly) throw new Error("Start a project session to run a plan.");
      if (data.action === "start") live.startPlan(data.plan as Plan);
      else if (data.action === "stop" || data.action === "pause" || data.action === "resume" || data.action === "cancelResume")
        live.controlPlan(data.action, String(data.id), data.limits);
      else throw new Error("Choose a valid action.");
    } catch (e) {
      throw new ApiError(e instanceof TurnRunning ? 409 : 400, (e as Error).message);
    }
    return json({ progress: live.runProgress }, 202);
  });

  router.post("/api/sessions", async ({ request }) => {
    const { provider, model, cwd, permissionLevel, workIn, ...rest } = await body(request);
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
      live = sessions.start(await startOptions(connection, place.cwd, settings.permissionLevel!, thinking, { sessionId, ...(place.worktree ? { worktree: place.worktree } : {}) }));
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

  const subscribeTab = liveChannels(router);
  router.get("/api/sessions/:id/events", ({ params, request }) => {
    const live = running(params.id!);
    const subscribe = (send: (event: LiveWireEvent) => void) => {
      // Snapshot and listener registration must be synchronous: no delta can fall between them.
      // The exchange is kept in memory from the record's appends (live-exchange.ts), not read from the file.
      send({ type: "stream_opened", session: liveEntry(live), exchange: live.exchange.snapshot(), replying: live.replyInProgress });
      return live.subscribe(event => send(wireEvent(event, live)));
    };
    const channel = request.headers.get("X-QM-Channel");
    if (channel !== null) return subscribeTab(channel, request.headers.get("X-QM-Subscription") ?? "", subscribe);

    // Standalone clients still get the original per-session NDJSON stream.
    const encoder = new TextEncoder();
    let stop = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        stop = subscribe(event => {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
          if (event.type === "session_ended") controller.close();
        });
      },
      cancel() { stop(); },
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
  });

  router.post("/api/sessions/:id/messages", async ({ request, params }) => {
    const live = running(params.id!);
    const { text, image, images, ...rest } = await body(request);
    if ("model" in rest || "provider" in rest) {
      throw new ApiError(400, `a message does not change the model; POST /api/sessions/${params.id}/model switches it (ADR-0018)`);
    }
    const attachments = normalizeChatImages(image, images);
    if (!attachments) throw new ApiError(400, `Attach up to ${MAX_CHAT_IMAGES} PNG or JPEG screenshots, each up to 5 MiB.`);
    if ((text !== undefined && typeof text !== "string") || (!attachments.length && (typeof text !== "string" || !text.trim()))) {
      throw new ApiError(400, "the message has no text");
    }
    const prompt = typeof text === "string" ? text.trim() : "";
    try {
      if ("answerGoal" in rest) {
        if (typeof rest.answerGoal !== "string" || !rest.answerGoal || attachments.length) throw new ApiError(400, "Expected a decision key and a text answer.");
        live.answerGoal(rest.answerGoal, prompt);
        return json({ turn: "started" }, 202);
      }
      // Auto selects from a text-only estimate; use the current model for an attachment.
      if (live.modelChoice.auto && !attachments.length) await live.chooseAutomatic(prompt);
      live.send(prompt, attachments);
    } catch (error) {
      if (error instanceof SwitchRefused || error instanceof GatewayError) throw new ApiError(400, error.message);
      if (error instanceof SessionEnded || error instanceof TurnRunning) throw new ApiError(409, error.message);
      throw error;
    }
    return json({ turn: "started" }, 202);
  });

  router.post("/api/sessions/:id/model", async ({ request, params }) => {
    const live = running(params.id!);
    const fields = await body(request);
    if (fields.auto !== undefined) {
      if (!OBJECTIVES.includes(fields.auto as Objective) || Object.keys(fields).some(key => key !== "auto" && key !== "draft") ||
        (fields.draft !== undefined && typeof fields.draft !== "string")) throw new ApiError(400, "Choose economy, balanced or quality by itself.");
      try {
        await live.chooseAutomatic(String(fields.draft ?? ""), fields.auto as Objective);
      } catch (error) {
        if (error instanceof SessionEnded || error instanceof TurnRunning) throw new ApiError(409, error.message);
        if (error instanceof SwitchRefused || error instanceof GatewayError) throw new ApiError(400, error.message);
        throw error;
      }
      return json({ session: liveEntry(live) });
    }
    // A role (milestone twelve) or both provider and model; `checkSettings` says what is wrong with either.
    let provider: ProviderName | undefined;
    let model: string | undefined;
    let reason: SwitchReason = { kind: "developer" };
    if (fields.role !== undefined) {
      if (typeof fields.role !== "string" || !fields.role) throw new ApiError(400, "name a role");
      if (fields.provider !== undefined || fields.model !== undefined) throw new ApiError(400, "name a role, or a provider and model, not both");
      const resolved = resolveModel(fields.role, live.models);
      if ("problem" in resolved) throw new ApiError(400, resolved.problem);
      ({ provider, model } = resolved);
      reason = { kind: "role", role: resolved.role ?? fields.role };
    } else {
      ({ provider, model } = checkSettings({ provider: fields.provider ?? null, model: fields.model ?? null }, false));
    }
    const { thinking, contextWindow } = checkChoice(fields);
    // Refused before the provider is reached, so a refusal costs nothing.
    if (live.busy) throw new ApiError(409, `a turn is running in session ${live.id}; switch the model once it has ended`);
    const connection = await reachProvider(() => connect(provider!, model!));
    try {
      live.switchModel(connection, { ...(thinking !== undefined ? { thinking } : {}), ...(contextWindow !== undefined ? { contextTokens: contextWindow } : {}) }, reason);
    } catch (error) {
      if (error instanceof SwitchRefused) throw new ApiError(400, error.message);
      if (error instanceof SessionEnded || error instanceof TurnRunning) throw new ApiError(409, error.message);
      throw error;
    }
    return json({ session: liveEntry(live) });
  });

  router.post("/api/sessions/:id/end", async ({ params }) => {
    const live = running(params.id!);
    const reason: EndReason = "user_exit";
    await live.end(reason);
    return json({ id: live.id, reason });
  });

  router.post("/api/sessions/:id/permissions/:toolCallId", async ({ request, params }) => {
    const live = running(params.id!);
    const { answer, prefix } = await body(request);
    if (answer !== "allow" && answer !== "deny" && answer !== "always") throw new ApiError(400, 'answer "allow", "deny" or "always"');
    if (prefix !== undefined) {
      if (answer !== "always") throw new ApiError(400, 'a prefix goes with "always" only');
      const pending = live.pendingPrompt;
      if (pending && pending.toolCallId === params.toolCallId && pending.name !== "shell") {
        throw new ApiError(400, "a prefix is for a shell command's rule only");
      }
      const problem = ruleProblem({ tool: "shell", prefix });
      if (problem) throw new ApiError(400, `the rule ${problem}`);
    }
    try {
      live.answer(params.toolCallId!, answer, prefix === undefined ? undefined : String(prefix).trim());
    } catch (error) {
      if (error instanceof PromptAlreadyDecided) throw new ApiError(409, error.message);
      if (error instanceof UnknownPrompt) throw new ApiError(404, error.message);
      throw error;
    }
    return json({ toolCallId: params.toolCallId, answer, ...(prefix !== undefined ? { prefix: String(prefix).trim() } : {}) });
  });

  router.post("/api/sessions/:id/budget", async ({ request, params }) => {
    const live = running(params.id!);
    const { answer, by, questionId } = await body(request);
    if (questionId !== undefined && typeof questionId !== "string") throw new ApiError(400, '"questionId" is not a question id');
    if (answer !== "raise" && answer !== "stop") throw new ApiError(400, 'answer "raise" (with "by") or "stop"');
    if (answer === "raise" && !(typeof by === "number" && by > 0 && Number.isFinite(by))) throw new ApiError(400, '"by" is not an amount above zero');
    try {
      const pending = live.pendingBudget;
      if (answer === "raise" && pending && (pending.unit === "requests" || pending.unit === "tokens") && !Number.isSafeInteger(by)) {
        throw new ApiError(400, "Use a whole number of " + pending.unit + ".");
      }
      if (answer === "raise" && pending?.next !== undefined && pending.limit + Number(by) < pending.spent + (pending.reserved ?? 0) + pending.next) {
        throw new ApiError(400, "The proposed limit does not cover the next request.");
      }
      live.answerBudget(answer === "stop" ? "stop" : { raise: by as number }, questionId);
    } catch (error) {
      if (error instanceof NoBudgetQuestion) throw new ApiError(409, error.message);
      throw error;
    }
    return json({ answer, ...(answer === "raise" ? { by } : {}) });
  });

  router.post("/api/sessions/:id/dialogs/:dialogId", async ({ request, params }) => {
    const live = running(params.id!);
    const { answer } = await body(request);
    if (answer !== undefined && typeof answer !== "boolean" && typeof answer !== "string") throw new ApiError(400, "answer true, false or text");
    try {
      live.answerDialog(params.dialogId!, answer);
    } catch (error) {
      if (error instanceof AnswerDoesNotFit) throw new ApiError(400, error.message);
      if (error instanceof UnknownDialog) throw new ApiError(404, error.message);
      if (error instanceof DialogAlreadyAnswered) throw new ApiError(409, error.message);
      throw error;
    }
    return json({ dialogId: params.dialogId, ...(answer !== undefined ? { answer } : {}) });
  });

  // Milestone thirteen, ticket 04: the developer's answer at a workflow gate, the app's only way past one.
  router.post("/api/sessions/:id/workflow/gate", async ({ request, params }) => {
    const live = running(params.id!);
    const { stage, decision, revision } = await body(request);
    if (revision !== undefined && !Number.isInteger(revision)) throw new ApiError(400, "invalid gate revision");
    if (decision !== "approve" && decision !== "reject") throw new ApiError(400, 'decision "approve" or "reject"');
    if (typeof stage !== "string") throw new ApiError(400, "name the stage the gate is for");
    try {
      live.answerGate(stage, decision === "approve" ? "approved" : "rejected", revision as number | undefined);
    } catch (error) {
      if (error instanceof SessionEnded || error instanceof TurnRunning || error instanceof WorkflowError) throw new ApiError(409, error.message);
      throw error;
    }
    return json({ stage, decision });
  });

  // Milestone nine: run the checks, as /verify does → 202 { checks: "started" }; 409 while a turn runs.
  router.post("/api/sessions/:id/verify", ({ params }) => {
    const live = running(params.id!);
    try {
      live.verify();
    } catch (error) {
      if (error instanceof SessionEnded || error instanceof TurnRunning) throw new ApiError(409, error.message);
      throw error;
    }
    return json({ checks: "started" }, 202);
  });

  router.post("/api/sessions/:id/workers/:workerId/cancel", ({ params }) => {
    const live = running(params.id!);
    const outcome = live.cancelWorker(params.workerId!);
    if (outcome === "unknown") throw new ApiError(404, `no running worker "${params.workerId}" in session ${live.id}`);
    return json({ workerId: params.workerId, outcome });
  });

  // What the developer is likely to send next (ADR-0033): asked by a page that shows the session, after a turn.
  router.post("/api/sessions/:id/suggestion", async ({ params }) => json({ text: (await running(params.id!).suggestion()) ?? null }));

  router.post("/api/sessions/:id/interrupt", ({ params }) => {
    const live = running(params.id!);
    return json({ outcome: live.interrupt(true) });
  });
}
