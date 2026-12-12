# Handoffs instead of compaction

When a session nears a configurable share of the model's context window, Quartermaster drafts a handoff at the next turn boundary and opens a new session from it. It never rewrites a live session. Compaction changes the start of the conversation, which discards the prompt cache and destroys the record of what was actually sent; a handoff leaves the old session intact and inspectable, and starts the new one small.

## Consequences

There is no "keep going in the same session forever" path, by design. The new session waits for the user by default; auto-continue is an opt-in setting (milestone five turned it on by default: see the second amendment). Stage boundaries in spec-driven work and briefs for workers reuse the same handoff mechanism.

## Amendment (2026-12-08, milestone three)

**The session's own model drafts the handoff, in a last turn of the old session.** That turn reuses the cached prefix, so most of its input is billed at cached-read rates, and it keeps one provider and one unit per session (ADR-0008). Drafting by a separate, cheaper model was rejected: it would resend the whole history at full input price and put a second price table into the work. Drafting by fixed rules alone was rejected as the default because rules cannot tell what matters; it remains only as a marked fallback when the drafting request itself fails: at once when it fails at the context limit, and at the developer's choice after any other failure. The drafting instruction is a versioned constant in the core, and its version is recorded with the turn.

> **Superseded in part (2026-12-10).** ADR-0012 replaced the versioned constant: the drafting instruction is the prompt file `HANDOFF.md`, and the drafting turn names it by source and SHA-256. `instructionVersion` is read only from records written before that change.

**One handoff starts at most one session.** Sessions linked by handoffs form a Session Chain, not a tree. Starting the same handoff twice is refused, naming the session already started from it; forking a chain would need its own ADR. The link is held by the new session's record (`started_from`), since a handoff may be started long after the old session ended.

## Amendment (2026-12-09, milestone five)

**Memory complements the Handoff; it does not replace it.** Milestone five adds Memory (ADR-0015). The question was raised whether a session could simply "compact into memory" instead of writing a Handoff. Rejected. Every agent memory system surveyed keeps working state apart from long-term memory, as `.scratch/extensible/memory-research.md` records: Letta's scratchpad versus its archive, mem0's run scope versus user scope, Codex waiting until a chat is idle. Work-in-progress state belongs to one task, must be read whole and in order, goes stale within hours, and must not be lost to a ranking miss. Top-k recall can promise none of that, and stale "currently doing X" facts would pollute later searches.

So the Handoff stays the working state. Three things change:

1. A session that ends by Handoff drafts the Handoff and the retrospective's Improvement Proposals in the same last turn, so it pays for one cached turn instead of two.
2. The Handoff may refer to memories by id instead of repeating lasting facts.
3. Handoffs are indexed as their own searchable kind, never recalled automatically.

**The default threshold moves to 40% and auto-continue is on.** The aim is to stay in the model's best range. Working "in one session as long as I want" means working along a Session Chain:
- Handoffs come at 40% of the context window, with `handoff.contextShare` 0.4.
- Auto-continue is on, with a run limit of 10.
- The Handoff carries the working state, memory the lasting facts, and the task list crosses the Handoff.

## Third amendment (2026-12-11): a context cap, and the default share at 50%

- **`contextCap`, 0.9 by default.** The context shares (`handoff.contextShare`, `warnings.contextShare`, `masking.contextShare`) are measured against this share of the model's context limit, not the whole of it. The top tenth of a window is left as headroom: a turn can grow well past the share before it ends, and the drafting turn still has to fit.
- **`handoff.contextShare` is 0.5 by default**, up from 0.4. With the cap that is 45% of the model's limit.
- **The limit itself is unchanged** wherever it is shown or recorded (`turn_usage.context.limit`, the Inspector, the Usage view). Only the thresholds move. A message that names a threshold gives both figures: the share of the limit, and the share of the cap it was judged on.
- **Rejected: recording a smaller limit.** The record would disagree with what the provider reports, and every view of a session would show a window the model does not have.
- The cap is read from the settings when a session runs, like the Handoff settings; it is not fixed per session.
