# Handoffs instead of compaction

When a session nears a configurable share of the model's context window, Quartermaster drafts a handoff at the next turn boundary and opens a new session from it. It never rewrites a live session. Compaction changes the start of the conversation, which discards the prompt cache and destroys the record of what was actually sent; a handoff leaves the old session intact and inspectable, and starts the new one small.

## Amendment (2026-12-08, milestone three)

**The session's own model drafts the handoff, in a last turn of the old session.** That turn reuses the cached prefix, so most of its input is billed at cached-read rates, and it keeps one provider and one unit per session (ADR-0008). Drafting by a separate, cheaper model was rejected: it would resend the whole history at full input price and put a second price table into the work. Drafting by fixed rules alone was rejected as the default because rules cannot tell what matters; it remains only as a marked fallback when the drafting request itself fails: at once when it fails at the context limit, and at the developer's choice after any other failure. The drafting instruction is a versioned constant in the core, and its version is recorded with the turn.

**One handoff starts at most one session.** Sessions linked by handoffs form a Session Chain, not a tree. Starting the same handoff twice is refused, naming the session already started from it; forking a chain would need its own ADR. The link is held by the new session's record (`started_from`), since a handoff may be started long after the old session ended.

## Consequences

There is no "keep going in the same session forever" path, by design. The new session waits for the user by default; auto-continue is an opt-in setting. Stage boundaries in spec-driven work and briefs for workers reuse the same handoff mechanism.
