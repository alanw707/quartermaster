# The session record is the source of truth

Each session is an append-only JSONL log, and every request the session sent must be rebuildable from that log alone. Each rebuilt request is checked against a hash of the bytes actually sent. The inspector, the cost meter, the context usage report, handoffs and the UI are all views over this one log. A disposable index in `~/.quartermaster/cache/history-v2` stores one checksummed file per record. It holds list metadata (including displayed titles and per-turn usage), request headers and byte ranges. The index can be rebuilt from the log at any time.

Opening a transcript skips request captures and shared blocks. Inspecting a request reads its captured bytes and any comparison requests from the original file. Resume and replay still read the log directly. A change in file identity or revision invalidates cached views. For an append, the indexer checks the earlier bytes against their digest unless the local writer witnessed every append. Torn records go through normal recovery and diagnostics.

Run `QM_INDEX_STRESS=1 bun test test/session-index.test.ts` to exercise 1,000 requests in a gigabyte-scale synthetic record. The default CI fixture uses the same request count with smaller bodies.

## Considered Options

- **Store every raw request body.** Rejected: each request repeats the whole conversation, so storage grows quadratically.
- **Rebuild requests from the log without verification** (as `dsh` does). Rejected: that shows what the harness believes it sent, not what it sent.
- **SQLite as the primary store.** Rejected: JSONL is greppable, diffable and easy to share; a derived index cannot lose data.

## Consequences

Anything that affects a request must be recorded as an event before the request is sent. Auth headers are never written to the log. Logs contain source code and stay on the local machine.
