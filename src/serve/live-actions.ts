import type { EndReason } from "../events.ts";
import { connect, GatewayError, type ProviderName } from "../gateway.ts";
import { ruleProblem } from "../permission-rules.ts";
import { NoBudgetQuestion, PromptAlreadyDecided, SessionEnded, TurnRunning, UnknownPrompt, type LiveSessions } from "./live-sessions.ts";
import { QueueClosed } from "../queue.ts";
import { ApiError, json, type Router } from "./router.ts";
import { AnswerDoesNotFit, DialogAlreadyAnswered, UnknownDialog } from "../dialogs.ts";
import { SwitchRefused, WorkflowError } from "../runner.ts";
import { MAX_CHAT_IMAGES, normalizeChatImages } from "../chat-image.ts";
import { OBJECTIVES, type Objective, resolveModel, type SwitchReason } from "../model-roles.ts";
import { body, checkSettings, checkChoice, reachProvider, liveEntry, runningSession } from "./live-contract.ts";

export function addSessionActions(router: Router, sessions: LiveSessions): void {
  const running = (id: string) => runningSession(sessions, id);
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
    const { answer, prefix, desktopAnswer } = await body(request);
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
      if (live.pendingPrompt?.name === "windows_desktop" && live.pendingPrompt.toolCallId === params.toolCallId &&
          (answer === "always" || (answer === "allow" && (typeof desktopAnswer !== "string" || !/^yes [a-f0-9]{8}$/.test(desktopAnswer))))) {
        throw new ApiError(400, "Enter the one-time desktop approval shown for this action.");
      }
      live.answer(params.toolCallId!, answer, prefix === undefined ? undefined : String(prefix).trim(), typeof desktopAnswer === "string" ? desktopAnswer : undefined);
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

  router.post("/api/sessions/:id/workers/:workerId/messages", async ({ params, request }) => {
    const { text } = await body(request);
    if (typeof text !== "string" || !text.trim()) throw new ApiError(400, "Enter a message for this job.");
    const live = running(params.id!);
    try {
      if (live.steerWorker(params.workerId!, text)) return json({ queued: true }, 202);
    } catch (error) {
      if (!(error instanceof QueueClosed)) throw error;
    }
    throw new ApiError(409, "This job is no longer taking messages. Your draft has been kept.");
  });

  router.post("/api/sessions/:id/jobs/:jobId/stop", async ({ params, request }) => {
    const { startedAt } = await body(request);
    const id = Number(params.jobId);
    if (!Number.isSafeInteger(id) || id < 1 || typeof startedAt !== "number" || !Number.isFinite(startedAt))
      throw new ApiError(400, "Choose a running command.");
    const outcome = await running(params.id!).stopBackgroundJob(id, startedAt);
    if (outcome === "inactive") throw new ApiError(409, "This command is no longer running.");
    if (outcome === "failed") throw new ApiError(409, "Could not stop this command. Check its status and retry.");
    return json({ outcome }, 202);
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
