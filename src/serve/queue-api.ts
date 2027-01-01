import { MAX_CHAT_IMAGES, normalizeChatImages } from "../chat-image.ts";
import { SwitchRefused } from "../runner.ts";
import { isQueueKind, QueueClosed } from "../queue.ts";
import { body, runningSession } from "./live-api.ts";
import { SessionEnded, type LiveSessions } from "./live-sessions.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Steering and follow-ups (milestone five, ticket 05): messages queued for a
 * running turn, taken by the loop and recorded only then (src/queue.ts).
 *
 *   POST   /api/sessions/:id/queue          { text?, image?, kind: "steer" | "followUp" } → 201 { id };
 *                                           409 while no turn of the developer's runs to take it
 *   PUT    /api/sessions/:id/queue/:itemId  { text } → 200 { id, text }; 404 once it was taken or removed
 *   DELETE /api/sessions/:id/queue/:itemId  → 200 { id }; 404 as for PUT
 *
 * Every change comes on the session's stream as `queue_changed { items }`, and
 * `stream_opened.session.queue` holds the queue as the stream opens. An
 * interrupt hands what is still queued back in its `interrupted { queue }`.
 */
export function addQueueRoutes(router: Router, sessions: LiveSessions): void {
  const queueText = (text: unknown) => {
    if (typeof text !== "string" || text.trim().length === 0) throw new ApiError(400, "the message has no text");
    return text.trim();
  };

  router.post("/api/sessions/:id/queue", async ({ request, params }) => {
    const live = runningSession(sessions, params.id!);
    const { text, kind, immediate, image, images } = await body(request);
    if (!isQueueKind(kind)) throw new ApiError(400, 'name a kind: "steer" or "followUp"');
    const attachments = normalizeChatImages(image, images);
    if (!attachments) throw new ApiError(400, `Attach up to ${MAX_CHAT_IMAGES} PNG or JPEG screenshots, each up to 5 MiB.`);
    const caption = attachments.length && (text === undefined || typeof text === "string") ? text?.trim() ?? "" : queueText(text);
    try {
      return json({ id: live.enqueue(caption, kind, immediate === true, attachments).id }, 201);
    } catch (error) {
      if (error instanceof SwitchRefused) throw new ApiError(400, error.message);
      if (error instanceof SessionEnded || error instanceof QueueClosed) throw new ApiError(409, error.message);
      throw error;
    }
  });

  router.post("/api/sessions/:id/queue/:itemId/steer", ({ params }) => {
    const live = runningSession(sessions, params.id!);
    if (!live.steerQueued(params.itemId!)) throw new ApiError(409, "This message is no longer available to steer.");
    return json({ id: params.itemId });
  });

  router.put("/api/sessions/:id/queue/:itemId", async ({ request, params }) => {
    const live = runningSession(sessions, params.id!);
    const text = queueText((await body(request)).text);
    if (!live.editQueued(params.itemId!, text)) throw new ApiError(404, `no queued message "${params.itemId}": it was delivered or removed`);
    return json({ id: params.itemId, text });
  });

  router.delete("/api/sessions/:id/queue/:itemId", ({ params }) => {
    const live = runningSession(sessions, params.id!);
    if (!live.removeQueued(params.itemId!)) throw new ApiError(404, `no queued message "${params.itemId}": it was delivered or removed`);
    return json({ id: params.itemId });
  });
}
