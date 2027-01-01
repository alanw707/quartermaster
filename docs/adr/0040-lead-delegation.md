# 0040. A lead can receive one worker report at a time

The command center needs to stay responsive while work runs. ADR-0023's ordinary delegate call still returns a single batch. A desktop start with mode `lead` selects the built-in Quartermaster bot. Its recorded bot identity restores the same tool allowlist on continuation and Handoff. Project profiles cannot widen that allowlist.

For a lead, validate and reserve the entire batch before returning a pending tool result. The agent loop terminates that tool batch and waits on completion or steering without asking a model to poll. Workers share the existing budget gates, permission gate and cancellation machinery. Studio assignments outside a live turn remain synchronous.

Each completion appends its own desktop_workers record. Grouping by call ID and sorting by job number keeps results together even when the last job finishes first. A user steer has priority. A short window groups nearby completions and a steer interrupts that wait. The model receives untrusted reports, never a worker transcript.

On reopening, replay report envelopes with no corresponding recorded delivery. For outstanding lead_dispatch entries, reconcile against the worker log only after checking ownership, job number, call and session identity. Replay a saved report once or mark a missing report stopped and retain the worktree. A manual Handoff requested while a lead has workers keeps their existing permission gate, budget and cancellation owner through completion. The old lead holds their reports without inference and appends them to a rule-built Handoff as untrusted data. The next session receives one message. Jobs do not change their process or worktree while writing.
