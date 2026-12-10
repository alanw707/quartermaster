# 05: Steering and follow-ups

**What to build:**

- **The core.** The runner passes `getSteeringMessages` and `getFollowUpMessages` to `runAgentLoop`, both in mode `all`.
  - A steer is delivered after the current batch of tool calls and before the next request; no call is skipped.
  - A follow-up is delivered when the loop would otherwise stop.
  - A message is recorded as a `user_message` with `delivery: "steer" | "followUp"` when the loop takes it, never when queued.
- **Routes:** `POST /api/sessions/:id/queue { text, kind }` → `{ id }`; `PUT` and `DELETE .../queue/:id`. The stream carries `queue_changed { items }`. Interrupt empties the queue and hands the items back in the `interrupted` event.
- **The app.**
  - While a turn runs, Enter queues a steer and Ctrl+Enter queues a follow-up.
  - Queued items show as chips above the composer, which can be edited (click) and removed (×).
  - Stop returns them to the composer text.
  - With no turn running, Enter sends as now and Ctrl+Enter also sends.
- **`qm run`:** a line typed during a turn is queued as a steer.

**Blocked by:** none

**Status:** not started

**Covers stories:** 26–29

- [ ] A fake provider holding a tool call open: a steer sent meanwhile is in the next request, after the tool result.
- [ ] A follow-up is delivered only after the final reply, and a second turn runs.
- [ ] Neither is in the record before delivery.
- [ ] Interrupt returns the queue.
- [ ] Playwright: chips, editing, removing, Ctrl+Enter, Stop returning text.

## Comments
