# The session record is the source of truth

Each session is an append-only JSONL log, and every request the session sent must be rebuildable from that log alone. Each rebuilt request is checked against a hash of the bytes actually sent. The inspector, the cost meter, the context usage report, handoffs and the UI are all views over this one log; the SQLite index is derived from it and can be rebuilt at any time.

## Considered Options

- **Store every raw request body.** Rejected: each request repeats the whole conversation, so storage grows quadratically.
- **Rebuild requests from the log without verification** (as `dsh` does). Rejected: that shows what the harness believes it sent, not what it sent.
- **SQLite as the primary store.** Rejected: JSONL is greppable, diffable and easy to share; a derived index cannot lose data.

## Consequences

Anything that affects a request must be recorded as an event before the request is sent. Auth headers are never written to the log. Logs contain source code and stay on the local machine.
