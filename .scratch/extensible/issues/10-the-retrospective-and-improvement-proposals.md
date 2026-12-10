# 10: The retrospective and Improvement Proposals

**What to build:** the third built-in extension.

- **Triggers.** `/retro`, and `on("session_ending")` when the session ends by `/end` or by Handoff, with `retro.auto: "end"` (default) and `retro.minTurns: 5`.
- **The turn.** A last turn in the same session, from the prompt file `RETRO.md`, recorded by source and hash. Before it, the extension appends one recorded message with the five nearest memories for each topic of the session, so the model can reconcile. The model answers with one JSON block of proposals:
  - memory: `add`, `update` (new text), `supersede` (old id, new text) or nothing;
  - an edit to an `AGENTS.md`, a prompt file or a skill (path and new text);
  - removal of memories unused for 60 days or past `expires`.

  `RETRO.md` says to save mistakes as rules (`type: mistake`) and never to save what the code, git or `AGENTS.md` already says.
- **With a Handoff.** A session ending by Handoff gets one combined instruction (`HANDOFF.md` then `RETRO.md`), and the single drafting turn's output is split into the Handoff and the proposals. The Handoff may refer to memories by id.
- **Recorded.** Each proposal is an `improvement_proposal { id, kind, target, before?, after }` event in the session's record.
- **The drawer's Proposals tab** lists pending proposals across ended sessions, each with a diff, and buttons to accept, edit then accept, or reject.
  - Accepting writes the file (superseding marks the old file `supersededBy`) and updates the index.
  - Every decision is a `proposal_decision` event, appended to the proposing session's record.
  - `retro.autoApply` (off) accepts all.
- **The smart-zone defaults.** `handoff.contextShare` 0.4, `handoff.autoContinue` true, `handoff.autoContinueLimit` 10.

**Blocked by:** 03, 04, 09

**Status:** done

**Covers stories:** 42–48

- [x] The fake provider answers the retrospective with fixed proposals, and they are recorded.
- [x] Accepting writes files and the decision, and the index updates.
- [x] Superseding keeps the old file.
- [x] A Handoff ending: one request holds both instructions, and the Handoff and proposals are split correctly.
- [x] Short sessions are skipped.
- [x] The new defaults are in effect: a session hands off at 40%.
- [x] Playwright: the Proposals tab.

## Comments

- **2026-12-10, done** (branch `claude/m5-ticket-10-retro-b71209`).
  - **Where:**
    - `extensions/retro/index.ts` is the built-in (third in `extensions/index.ts`, after `example`). It holds `/retro`, the `session_ending` handler and the nearest-memories message.
    - `prompts/RETRO.md` is the instruction. It is in `BUILTIN_PROMPTS`, so a project's or user's `RETRO.md` replaces it as any prompt file does.
    - `src/proposals.ts` holds the shared model: parsing the reply's block, drafting, applying, deciding, and listing the pending proposals.
    - `src/serve/proposals-api.ts` holds the routes. `ui/components/proposals.tsx` is the drawer tab; its CSS is at the end of `ui/style.css` and uses the redesign tokens.
    - `retro` settings are in `src/settings.ts`. The new Handoff defaults are in `src/handoff-settings.ts`.
  - **Record shapes (for ticket 11):**
    - `improvement_proposal { id, by, kind, target, before?, after, memoryId?, supersedes?, why? }`.
      - `id` is `p1`, `p2`, ... per session, counted on from earlier events when a session is continued. `by` is the extension's name (`"retro"`).
      - `kind` is one of `memory_add`, `memory_update`, `memory_supersede`, `memory_remove`, `file_edit`.
      - `target` is the absolute path of the file it writes. `before` is that file's text when the proposal was made (absent for an add). `after` is the new text, and `""` for a remove.
      - `memoryId` is the memory's id, for the memory kinds. `supersedes` is `{ id, path }` of the old memory.
    - `proposal_decision { proposalId, decision: "accepted" | "rejected", by: "developer" | "autoApply", edited?: true, after?, written? }`.
      - `after` is present only when the developer edited the text before accepting.
      - `written` is `[{ path, hash: "sha256:…" | null }]`, the files written on accept. A remove has `hash: null`; a supersede lists both the new file and the old one, which gains `supersededBy`.
      - The decision is appended to the *proposing* session's record, which is ended. `decideProposal` reopens it with `new SessionRecord(id, lastSeq + 1)`.
    - A pending proposal is one with no decision. The retrospective's prompt is a `user_message` with `prompt: { name: "RETRO.md", source, hash }`. The nearest-memories message is a `user_message` `by: "retro"` that comes before it.
  - **API:**
    - `GET /api/proposals` returns `{ proposals: [{ sessionId, cwd, model, endedAt, proposal }] }`, covering ended sessions only.
    - `POST /api/proposals/:sessionId/:proposalId` takes `{ decision: "accept" | "reject", after? }` and returns `{ decision }`.
    - Errors:
      - 400 for a bad body or unusable memory text;
      - 404 for an unknown session or proposal;
      - 409 when the proposal has already been decided, when its session is running, when its file has changed since the proposal was made, or when an add's or supersede's target already exists.
  - **Extension API additions (also in `quartermaster-extension.d.ts`):**
    - `qm.settings` is a deep-frozen copy of the session's settings.
    - `qm.propose(drafts)` records the proposals and returns them; with `retro.autoApply` it applies them too.
    - `sendMessage(..., { prompt })` records a prompt file's source and hash on the message.
    - A `session_ending` handler may return `{ turn, prompt?, reply? }`. `reply(text)` receives the last turn's reply and may return the text that remains after taking its part.
    - `session_ending` now also fires with `reason: "handoff"`.
  - **Handoff ending:**
    - `requestHandoff` calls `session.handoffEnding()` before drafting. It runs `session_ending` with reason `"handoff"` and splices out the messages the handlers sent.
    - Those messages go before the drafting message. The drafting text is `HANDOFF.md` followed by each handler's `turn`, joined by a blank line, so one request carries both instructions.
    - Each handler's `reply` takes its block; what remains, trimmed, is the Handoff.
    - The drafting marker `WrittenByQuartermaster` gains `added: [{ by, prompt? }]`, so the record says which prompt files went into the drafting message.
  - **Triggers:**
    - `retro.auto: "end"` runs on `user_exit` (`/end`) and `handoff` endings only, and only when the session has at least `retro.minTurns` turns (`turn_usage` events).
    - `/retro` runs at any time.
    - A reply without the block is warned about (`[retro] warning: ...`). Each proposal that cannot be drafted is warned about separately, and the others are kept.
  - **Removal candidates:** memories past `expires`, or more than 60 days old with no hits in 60 days (`MemoryIndex.strengths(now, days)` gained the `days` argument). They are listed in the nearest-memories message for the model to propose removing. Accepting a remove deletes the file, which stays recoverable from the proposal's `before`.
  - **Tests:**
    - `test/retro.test.ts` has 7 tests.
    - `test/serve-proposals.test.ts` has 3.
    - `test/ui-proposals.test.ts` has 2 (Playwright), and is added to `test:ui`.
    - `test/handoff-trigger.test.ts` has a new test for the smart-zone defaults with no config: a Handoff at 40%, then auto-continue "1 of 10".
  - **Tests pinned for the new defaults.** Each now writes the old settings explicitly; no assertion was weakened.
    - `handoff-trigger.test.ts`:
      - "past the default share of 80%" became "...40%" and pins `autoContinue: false`;
      - "a share exactly at the setting", "the check waits for the turn to end" and "the context warning keeps its own share" pin `autoContinue: false`.
    - `handoff-auto-continue.test.ts`: "auto-continue is off by default" became "with handoff.autoContinue off, ..." and pins `autoContinue: false`.
    - `live-auto-continue.test.ts`: "with no hook and handoff.autoContinue off" now writes `autoContinue: false`.
    - `serve-settings.test.ts`: the user layer's value is now `false` (the opposite of the new default), and the default after a clear is `true`.
    - `settings.test.ts`: the expected defaults are 0.4, true and 10, plus the three `retro.*` lines.
    - `serve-suggestions.test.ts` (context near the limit) pins `handoff: { contextShare: 0.8, autoContinue: false }`, as does `warnings.test.ts` for both context-warning tests. The second of those is renamed "with no warnings in the config file ...".
  - **Tests updated for the always-loaded `retro` built-in** (extension lists and command lists):
    - `continue.test.ts`, `extensions.test.ts`, `mcp-session.test.ts`, `serve-composer.test.ts` and `skills-session.test.ts`;
    - `ui-composer.test.ts`, which now types `/rev` instead of `/re`, since `/retro` also matches `/re`;
    - `ui-layout.test.ts`.
  - **Merge notes:**
    - Ticket 07's built-in task list will touch the same extension-list and command-list expectations. Expect conflicts in those test files; the fix is to list both built-ins.
    - The changes to `src/runner.ts`, `src/settings.ts` and `extensions/index.ts` are additive.
    - The app's `handoff_drafting` broadcast still names `HANDOFF.md` alone, although RETRO.md goes into the same request. Ticket 11's inspector can show `added` from the marker.
    - The existing `sessions.test.ts` test "a record with a torn last line" takes about 6 s on the base commit as well, so it hits the 5 s limit under load. That is not caused by this ticket.
