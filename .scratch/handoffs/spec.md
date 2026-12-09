# Milestone three: Handoffs

Status: done (2026-12-09); tickets 01–10 under `issues/` all done, open questions in ticket 10's Comments

Labels: ready-for-agent

## Problem Statement

A session that fills its model's context window warns me and then fails at the provider's limit. The work in it is not lost, since the record keeps everything, but to carry on I have to open a new session and retell it what was done, by hand, from memory. I cannot move a piece of work to a cheaper or stronger model without the same retelling, because a session keeps one model from start to end (ADR-0008). And when I do start over, nothing links the new session to the old one, so I cannot see what one piece of work cost across the sessions it took.

## Solution

**Handoffs** (ADR-0002, amended). When a session nears a set share of its context window, or when I ask, the session's own model drafts a Handoff in one last turn: a short document in fixed sections that holds what a fresh session needs to continue. Drafting it ends the session. I read the Handoff, edit it if I want, choose the model, and start a new session from it, whose first message is the Handoff and nothing else. Sessions linked this way form a **Session Chain**, and cost is reported per session and per chain. Both clients, `qm run` and the app, drive the same operations in the core. Every step is recorded; neither record is ever rewritten (ADR-0003).

## User Stories

### Triggering a Handoff

1. As a developer, I want a Handoff drafted automatically when a session's context passes a share of the window I set, so that a session never just runs into the provider's limit.
2. As a developer, I want that share to be its own setting (`handoff.contextShare`, default 0.8), apart from the context warning, so that I can be warned before the Handoff comes.
3. As a developer, I want to turn the automatic trigger off (`null`), so that I decide when to hand off.
4. As a developer, I want to ask for a Handoff at any time, with `/handoff` in `qm run` or a button in the app, so that I can hand off early, for example to move to another model.
5. As a developer, I want the automatic trigger to act only between turns, so that a turn is never cut off in the middle of its tool calls.
6. As a developer, I want to be told once at session start when the model's context limit is unknown, and that only `/handoff` will work, so that I am not surprised by a Handoff that never comes.

### Drafting

7. As a developer, I want the Handoff drafted by the session's own model in a last turn of the session, so that it reuses the cached prefix and stays in one provider and unit.
8. As a developer, I want the drafting turn's tokens and cost recorded and shown like any turn's, so that I know what the Handoff cost.
9. As a developer, I want the Handoff in fixed sections (Goal, Done so far, Decisions made, Files involved, Next steps, Open questions), so that it is quick to check and to edit.
10. As a developer, I want the drafting instruction to be a fixed, versioned text whose version is recorded with the turn, so that any Handoff can be traced to the instruction that made it.
11. As a developer, I want the drafting turn shown in the Exchange labelled "Handoff requested by Quartermaster", so that I can tell its instruction from my own messages.
12. As a developer, I want the drafting request to open in the Inspector like any other, so that I can see what it sent.
13. As a developer, I want a Handoff built by fixed rules, in the same sections and clearly marked as rule-built, when the drafting request fails at the context limit, so that I am never left with nothing.
14. As a developer, I want an interrupt during drafting to cancel the Handoff and leave the session open, recorded as an interrupted turn, so that I can change my mind.
15. As a developer, I want a drafting request that fails for any other reason, after the usual retries, to offer me "retry drafting" or "build by fixed rules", so that I choose what happens.

### Reviewing and starting

16. As a developer, I want drafting the Handoff to end the session with reason `handoff`, so that the record says why it ended.
17. As a developer, I want to read the Handoff and then start, edit or leave it, so that nothing starts without my say.
18. As a developer, I want to edit the Handoff before the new session starts, so that I can correct or sharpen it.
19. As a developer, I want both the drafted and the final text kept, so that I can see what I changed.
20. As a developer, I want the new session to default to the same provider and model, and to let me choose any other with its context limit shown, so that a Handoff is how I move work to another model (ADR-0008).
21. As a developer, I want the new session to default to the same project folder and permission level, both changeable at the start, so that continuing is one step.
22. As a developer, I want the new session's first request to hold only the Handoff text after the system prompt and tool definitions, so that it starts small.
23. As a developer, I want to start a Handoff I left unstarted later, with `qm run --from <session-id>` or from the past session in the app, so that I can stop for the day.
24. As a developer, I want a Handoff to start at most one session, and a second start to be refused naming the session already started from it, so that a chain never forks by accident.
25. As a developer, I want `[s]tart · [e]dit · [q]uit` in `qm run` after the Handoff is shown, with edit opening the text in `$EDITOR` (or Notepad when unset), so that the command line needs no app.
26. As a developer, I want the same choices in the app in a panel with an editable text area, so that both clients behave the same.

### Auto-continue

27. As a developer, I want an opt-in setting (`handoff.autoContinue`, default off) that starts the new session on the same model and sends the Handoff at once, so that long work can carry on without me.
28. As a developer, I want permission prompts still asked in a session started by auto-continue, so that auto-continue never widens what runs without my say.
29. As a developer, I want auto-continue to stop and wait for me after 3 automatic Handoffs in a row (configurable), counted afresh whenever I type a message, so that a runaway chain cannot keep spending.

### Session Chains

30. As a developer, I want the session list (`qm sessions` and the app) to show which session each one was started from, and to mark a Handoff not yet started, so that I can follow and resume chains.
31. As a developer, I want a past session to link to the session before and after it in its chain, and to show the chain's total cost, so that I see what a piece of work cost.
32. As a developer, I want `qm cost <id> --chain` to print the per-turn table across the whole chain, so that I can study it on the command line.
33. As a developer, I want a chain's total shown per unit, never adding credits, dollars and notional dollars together, so that a chain that crosses providers stays honest.

### Suggestions

34. As a developer, I want the "ran near its context limit" suggestion to point to lowering `handoff.contextShare`, so that its advice matches how sessions now continue.
35. As a developer, I want the cheaper-model suggestion to say "hand off to <model>", so that it names the way to act on it.

### Carry-over from milestone one

36. As a developer, I want a turn whose request was rejected to show no usage rather than `0.000000 (copilot, credits)`, and not to count as a priced session, so that totals are honest.
37. As a developer, I want a rejection line not to end with `..` when the provider's message ends with a full stop, so that the output reads cleanly.
38. As a developer, I want the Ctrl+C hint at the empty prompt printed once, so that the second press does not look like it was ignored.

## Implementation Decisions

- **One core operation set, two clients** (ADR-0009). The core offers: request a Handoff; read a session's Handoff; start a session from a Handoff (with optional edited text, provider, model, folder, permission level). `qm run` and `qm serve` both call these; the serve API gains resources for the same three.
- **Trigger.** After each turn's `turn_usage`, if the context share is at or past `handoff.contextShare` and the session's context limit is known, the runner drafts before reading the next message. `/handoff` and the app's button request it at the same point. Settings live in `config.json` under `handoff` (`contextShare`, default 0.8, null for off; `autoContinue`, default false; `autoContinueLimit`, default 3), read and checked as `warnings` is today.
- **Drafting turn.** A normal turn whose user message is the drafting instruction, a versioned constant in the core. The turn's record events carry the instruction's version and mark it as harness-written. It is costed, warned about and inspectable like any turn. Its tool set is the session's own (unchanged, ADR-0006); the instruction asks for text only.
- **Fallback built by fixed rules.** Only when the drafting request fails at the provider's context limit, or when the user picks it after another failure. Built from the record alone, into the same sections: first user message (Goal), files written or edited (Files involved), the last model reply (Done so far), and empty Decisions, Next steps and Open questions for the user to fill. Marked rule-built in the record and wherever it is shown.
- **Record events.**
  - Old session: the drafting turn's events; then `handoff` `{ text, drafted: "model" | "rules", instructionVersion }`; then `session_end` with the new `EndReason` `"handoff"`.
  - New session: `started_from` `{ sessionId, text }` as its first event after the session start, holding the final (possibly edited) text. The Handoff text is then the first user message.
  - The old record never names its successor. A session's successor is found by scanning records for a `started_from` naming it.
- **One start per Handoff.** Starting from a Handoff first scans for an existing `started_from` naming that session and refuses with the id it finds (409 in the serve API).
- **Interrupt and failure during drafting.** An interrupt ends the drafting turn as interrupted, records no `handoff`, and the session stays open. A context-limit failure goes straight to the fallback built by fixed rules. Any other failure, after the existing retries, asks the client: retry drafting, or build by fixed rules.
- **Editing.** `qm run` writes the text to a temporary file and runs `$EDITOR` on it (Notepad when unset), then reads it back. The app edits in a text area. Either way the edited text goes to "start from Handoff".
- **Auto-continue.** Starts the new session on the same provider, model, folder and permission level, and sends the Handoff at once. The count of automatic Handoffs in a row is carried to the new session at start (in `started_from`, `autoContinueCount`) and reset by any message the user types; at the limit the runner waits for the user as if auto-continue were off.
- **Session Chain views.** The chain of a session is followed backwards through `started_from` and forwards by scanning. Session listings gain "from" and "Handoff not started"; the past-session view gains previous and next links and chain totals; `qm cost --chain` prints every session's turns in chain order with per-session subtotals and per-unit chain totals. Notional cost stays apart.
- **Suggestions.** `context_near_limit` and `cheaper_model` are reworded only. No new rules.
- **Carry-over fixes.** A turn with no usage because its request was rejected prints and records no cost and is not counted as priced; the rejection line does not add a full stop when the message ends with one; the Ctrl+C hint prints once.
- **No mid-session model switch** still (ADR-0008); a Handoff is the way to change models.

## Testing Decisions

- No new seam. The command-line tests drive `qm run` against the fake providers; the serve tests drive `qm serve` over HTTP against the same fakes (`test/harness.ts` and the serve tests are the prior art).
- The fakes script the drafting reply, and can return a context-overflow error to force the fallback built by fixed rules.
- Asserted on both records: the drafting turn (marked harness-written, with the instruction's version), `handoff`, `session_end` `"handoff"`, `started_from` with the final text; and that the new session's first request, as the fake received it, holds only the system prompt, tool definitions and the Handoff text. Both sessions' requests still rebuild and verify.
- A second start from the same Handoff is refused, on the command line and through the serve API.
- Auto-continue stops at its limit; a typed message resets the count.
- Interrupt during drafting leaves the session open with no `handoff`.
- `$EDITOR` in the command-line tests points at a small script that rewrites the file, so editing is tested end to end.
- `qm cost --chain` and the chain totals are checked across a chain that crosses providers, never summing units.
- The existing command-line output tests stay green, apart from the carry-over fixes, whose new output gets its own tests.
- One Playwright test: draft a Handoff from the app, edit it, start the new session, see its first reply.

## Out of Scope

- Memory and improvement proposals; chief and workers; skills and modes (including plan mode); MCP and extensions; the SQLite index and search (later milestones).
- Forking a Session Chain (one Handoff, several sessions); it would need its own ADR (ADR-0002, amended).
- Switching model mid-session (ADR-0008).
- Spec-stage boundaries and worker briefs, which will reuse Handoffs later.
- The milestone-one manual runs (Anthropic API, billing comparisons) and the missing prices (`gpt-4.1` on Copilot, the `gpt-6-*` Codex models).
- Logging in from the app, an auto-updater, code signing, macOS and Linux.

## Further Notes

- Tickets (2026-12-08), each a thin slice through the core and a client, tested at the existing seams:

  | # | Ticket | Blocked by | Stories |
  | --- | --- | --- | --- |
  | 01 | Carry-over fixes from milestone one | none | 36–38 |
  | 02 | A Handoff on demand in `qm run` (tracer bullet; the three core operations) | none | 4, 7–12, 16, 17, 20–22 |
  | 03 | The automatic trigger and its settings | 02 | 1–3, 5, 6 |
  | 04 | Edit the Handoff, choose the model, start later | 02 | 17–21, 23–25 |
  | 05 | When drafting fails: interrupts and the rule-built fallback | 02 | 13–15 |
  | 06 | Auto-continue | 03, 04 | 27–29 |
  | 07 | Handoffs in the app | 04, 05 | 4, 11, 14, 15, 17, 18, 20, 21, 23, 24, 26 |
  | 08 | Session Chains in listings, views and `qm cost --chain` | 02 | 30–33 |
  | 09 | Suggestions name the Handoff | 03 | 34, 35 |
  | 10 | Manual check against a real provider | 01–09 | none directly |

  After 02, tickets 03, 04, 05 and 08 can run in parallel; 01 can run at any time.
- Design settled with the user on 2026-12-08 (grilling session, 21 decisions). GLOSSARY.md gained **Session Chain** and a sharper **Handoff**; ADR-0002 gained an amendment on who drafts and on one start per Handoff.
- Closed 2026-12-09 by ticket 10's run against real Copilot and Codex: every request verifies, and the drafting turn reads the old session's prefix from cache on both. The questions it raised were decided the same day (ticket 10's Comments, ADR-0011): the Handoff printed once in `qm run`, the context warning says a Handoff follows, policy-disabled Copilot models are not offered, Codex's share stays measured against `context_window`, and Codex's real in-stream overflow is recognised. A terminal `$EDITOR` got none of the keys typed while it ran (`qm` read stdin ahead); fixed, and confirmed with real vim. The installed window was clicked through as well (Playwright attached to its WebView2).
