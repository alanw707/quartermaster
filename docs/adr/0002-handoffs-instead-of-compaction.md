# Handoffs instead of compaction

When a session nears a configurable share of the model's context window, Quartermaster drafts a handoff at the next turn boundary and opens a new session from it. It never rewrites a live session. Compaction changes the start of the conversation, which discards the prompt cache and destroys the record of what was actually sent; a handoff leaves the old session intact and inspectable, and starts the new one small.

## Consequences

There is no "keep going in the same session forever" path, by design. The new session waits for the user by default; auto-continue is an opt-in setting. Stage boundaries in spec-driven work and briefs for workers reuse the same handoff mechanism.
