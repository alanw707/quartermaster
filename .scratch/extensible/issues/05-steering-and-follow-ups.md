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

**Status:** done

**Covers stories:** 26–29

- [x] A fake provider holding a tool call open: a steer sent meanwhile is in the next request, after the tool result.
- [x] A follow-up is delivered only after the final reply, and a second turn runs.
- [x] Neither is in the record before delivery.
- [x] Interrupt returns the queue.
- [x] Playwright: chips, editing, removing, Ctrl+Enter, Stop returning text.

## Comments

- **Done (2026-12-09).** The queue is `MessageQueue` in `src/queue.ts`, one per runner `Session` (`session.queue`), in memory only. It is open only while a turn the developer started runs (not a Handoff drafting turn): `add` while closed throws `QueueClosed` (409 over HTTP). The runner passes `getSteeringMessages` (takes every steer) and `getFollowUpMessages` (takes every follow-up, plus any steer that came too late for the last check) to `runAgentLoop`. A taken message is recorded as `user_message` with `delivery` when the loop emits it, and the runner emits `message_delivered`. Once `getFollowUpMessages` finds nothing, the queue closes. At the end of a turn whatever is left is handed back: in `interrupted.queue` after Ctrl+C, and in `turn_ended.returned` after a failed request (a small addition, so a failure loses nothing either).
- **Routes** are in `src/serve/queue-api.ts`: POST, PUT, DELETE. `queue_changed { items }` comes on the stream, and `stream_opened.session.queue` holds the queue as a page opens. The router gained `put` and `delete`.
- **The app:** chips above the composer, labelled steer or follow-up; click a chip to edit it (Enter saves, Esc cancels) and × to remove it. Enter while busy queues a steer, Ctrl+Enter (⌘+Enter) a follow-up. With no turn running, Ctrl+Enter sends. Stop puts the queued texts back after the draft, blank-line separated. A delivered message shows as "you (steer)" or "you (follow-up)", also when the record is read back (`exchange` carries `delivery`). If a queue request is refused because the turn closed its queue as it ended, the text is sent as a message once the turn is over. The older composer test, "Enter waits while a turn runs", now expects a steer.
- **`qm run`:** `src/steer-input.ts` reads lines as steers during a turn, only when stdin is a terminal (or `QM_TEST_STEERING` is set in tests). Piped input stays one line per turn or answer, so scripts and the existing tests are unchanged. Reading pauses while a permission prompt waits. A `/command`, or a line that arrives as the turn closes its queue, is put back (`LineReader.putBack`) for the prompt after the turn. Lines print `qm: steering: …` / `qm: follow-up: …` on delivery and `qm: not sent: …` when handed back.
- **Choices beyond the ticket:** a delivered message resets the auto-continue count, as any message the developer types does. That keeps `recordedSettings`, which counts user messages without `writtenBy`, consistent.
- **For ticket 03:** `sendMessage` with `deliverAs: steer | followUp` should go through `session.queue.add`. The item has no `by` field yet, and delivery treats every queued message as the developer's (the auto-continue reset, the CLI's "steering:" line). Ticket 03 needs to add `by` to `QueuedMessage`, pass it through `deliver` into the recorded `user_message`, and decide what a steer sent while no turn runs does (today it throws `QueueClosed`).
- **Tests:** `test/steering.test.ts` (runner, in process), `test/serve-queue.test.ts`, `test/steering-cli.test.ts`, `test/ui-queue.test.ts` (Playwright, added to `test:ui`).
