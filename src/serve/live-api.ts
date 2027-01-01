import { delegatedTo, delegationTarget, delegateTo } from "./delegation-target.ts";
import { liveChannels } from "./live-channels.ts";
import type { exchange } from "../exchange.ts";
import { TurnRunning, type HandoffEvent, type LiveSessions } from "./live-sessions.ts";
import { library, saveTemplate } from "./studio.ts";
import type { Plan } from "../studio.ts";
import { ApiError, json, type Router } from "./router.ts";
import { body, liveEntry, runningSession, wireEvent, type LiveWireEvent } from "./live-contract.ts";
import { addStartRoutes } from "./live-start.ts";
import { addSessionActions } from "./live-actions.ts";
export * from "./live-contract.ts";

/**
 * Running sessions (ticket 04):
 *
 *   POST /api/sessions starts a folder or worktree session. GET /api/sessions/:id/events streams its snapshot then updates.
 *   GET /api/sessions/:id/delegate-to/:target previews a destination; POST confirms a standalone batch.
 *   GET /api/sessions/:id/delegated tells where the latest plan was sent, if it was.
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

export function addLiveRoutes(router: Router, sessions: LiveSessions): void {
  const running = (id: string) => runningSession(sessions, id);
  const delegation = "/api/sessions/:id/delegate-to/:target";
  router.get("/api/sessions/:id/delegated", async ({ params }) => json({ target: await delegatedTo(sessions, running(params.id!)) }));
  router.get(delegation, async ({ params }) => json(await delegationTarget(running(params.id!), running(params.target!))));
  router.post(delegation, async ({ params, request }) => {
    const target = running(params.target!);
    await delegateTo(sessions, running(params.id!), target, await body(request));
    return json({ id: target.id }, 202);
  });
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
  router.post("/api/sessions/:id/preview-plan", async ({ params, request }) => {
    const live = running(params.id!);
    const { plan } = await body(request);
    try {
      return json(await live.studio.preview(plan as Plan));
    } catch (error) {
      throw new ApiError(400, (error as Error).message);
    }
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

  addStartRoutes(router, sessions);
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

  addSessionActions(router, sessions);
}
