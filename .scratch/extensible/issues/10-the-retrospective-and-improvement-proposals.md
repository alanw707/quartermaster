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

**Status:** not started

**Covers stories:** 42–48

- [ ] The fake provider answers the retrospective with fixed proposals, and they are recorded.
- [ ] Accepting writes files and the decision, and the index updates.
- [ ] Superseding keeps the old file.
- [ ] A Handoff ending: one request holds both instructions, and the Handoff and proposals are split correctly.
- [ ] Short sessions are skipped.
- [ ] The new defaults are in effect: a session hands off at 40%.
- [ ] Playwright: the Proposals tab.

## Comments
