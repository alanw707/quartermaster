# Memory is files, the index is derived, and every retrieval is recorded

**Storage**
- Each **Memory** is one markdown file with frontmatter: `description`, `type`, `pinned`, `tags`, `created`, `fromSession`, `expires`, `supersededBy`.
- The user's memories live in `~/.quartermaster/memory/`, a project's in `.quartermaster/memory/`. The types are `user`, `feedback`, `project`, `reference` and `mistake`.
- A SQLite index (`~/.quartermaster/index.db`, FTS5, ranked with BM25) is derived from the files and can be rebuilt from them at any time, as ADR-0003 says of the index over session records.
- Handoffs are indexed too, as their own kind.

**Retrieval** reaches the model in three ways, each recorded:

1. **At start**, the system prompt's `{{memory}}` holds an index of memories, one line each with a 4 KB cap, plus the bodies of pinned ones, with a 1 KB cap. Their paths and hashes are in `session_start`.
2. **Before each developer message**, the best three unseen matches are appended as one compact note (id, description, score), a `user_message` with `by: "memory"` listing each memory's path and hash.
3. **The tools `memory_search` and `memory_get`** let the model look things up and read a memory whole.

Handoffs are searchable but never recalled automatically.

**Writing**
- Memory is written only through Improvement Proposals that the developer approves, or by editing the files directly.
- Proposals come from a retrospective at the end of a session. Each candidate is reconciled against its nearest memories: add, update, supersede or nothing.
- An updated memory is superseded rather than deleted: the old file stays, marked `supersededBy`, and leaves the index.
- Expired memories leave the index too.
- A memory's strength, meaning how often it was recalled or read, is counted from session records rather than stored.

## Considered Options

- **A database as the source of truth.** Rejected: memories would stop being greppable, diffable and committable with a project. A derived index gives the same search without that loss. Basic Memory takes the same approach.
- **One `MEMORY.md` per layer.** Rejected: it doesn't scale past a few kilobytes, and it can't be searched or ranked.
- **Embeddings and vector search now.** Deferred: Anthropic has no embeddings API, and a local model would add hundreds of megabytes to a small engine. BM25 is deterministic and offline. Embeddings can come later behind the same search function if the week of use shows BM25 is too literal.
- **Silent retrieval into the prompt per request**, as many memory layers do. Rejected by ADR-0013: recall is an appended, recorded message.
- **Replacing the Handoff with memory.** Rejected; see the amendment to ADR-0002.

## Consequences

- **What a session knows:** it knows what was recorded into it, and nothing else. A memory written during a session reaches only later sessions, apart from what search returns to it.
- **Deterministic recall:** the same files and the same message give the same note.
- **Disk use:** memory never shrinks on its own. Pruning is proposed by the retrospective (unused for 60 days, or past `expires`) and approved like any other change.

## Amendment (2026-12-11, milestone thirteen)

Memory gains provenance; see ADR-0027. The frontmatter adds `source` (session ids; an older `fromSession` is read as one), `approved`, `verified`, `files` (path to hash), `conflict` and `retired`. A retired memory leaves the index, recall and search as a superseded one does, and stays on disk. The `{{memory}}` lines and recall notes mark a memory "unapproved", "may be stale" or "in conflict", and the recorded refs carry the marks (`marks`). Recall is still deterministic for the same files, message and day: a mark depends also on the day and on the hashes of the files a memory names, both of which the record shows through the marks.

## Optional local verification

[Memory Integrity](../memory-integrity.md) is a personal policy. Only the user's setting can enable or disable it. When enabled, local verification receipts under the Quartermaster home restrict automatic injection; the receipt stores a hash, not the memory text. Losing the receipt requires another Verify. An earlier approval, agent-supplied dates or high retrieval strength cannot replace it. Explicit inspection remains available with warnings, and retrospective proposals stay pending. The recorded prompt and retrieval events, not today's receipt, remain the source for replay.
