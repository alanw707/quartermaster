# 09: Memory: files, index, recall and search

**What to build:** ADR-0015.

- **Files.** One markdown file per memory in `~/.quartermaster/memory/` and `.quartermaster/memory/`.
  - **Frontmatter:** `description`, `type` (`user | feedback | project | reference | mistake`), `pinned`, `tags`, `created`, `fromSession`, `expires`, `supersededBy`.
  - **The id:** the file name, a slug of the description plus a short hash.
  - **Validation:** a file with bad frontmatter is warned about and left out.
- **The index.** `~/.quartermaster/index.db` through `bun:sqlite`, FTS5 over description, tags and body, ranked with BM25.
  - It is brought up to date at session start and after every write, by file modification time and hash. `qm memory reindex` rebuilds it from scratch.
  - Superseded and expired memories are left out.
  - Handoffs are indexed from session records as kind `handoff`.
- **`{{memory}}`** in `SYSTEM.md` holds:
  - the index lines (`- <id> [<type>] <description>`, project first, then by strength, capped at 4 KB);
  - then the pinned bodies (capped at 1 KB).

  It is fixed at start, with paths and hashes in `session_start.memory`. The default `SYSTEM.md` gains the placeholder and a line on the memory tools.
- **Recall.**
  - Before each developer message (not extension, skill or steering messages), the top 3 matches for its text, above a threshold and not yet seen in the session, are appended as one `user_message` with `by: "memory"` and `memories: { id, path, hash }[]`.
  - The note lists id, description and score.
  - Settings: `memory.recall` (on) and `memory.recallCount` (3).
  - "Seen" means recalled, fetched, or in the start index's pinned bodies.
- **Tools.** `memory_search { query, kind? }` returns compact matches; `memory_get { id }` returns the full text. Both are read-only, core, and have prompt files.
- **Strength.** The count of recall and `memory_get` hits in session records of the last 90 days, computed into the index, never written to the files. It nudges ranking.

**Blocked by:** none

**Status:** not started

**Covers stories:** 33–41

- [ ] Fixture memory sets for user and project.
- [ ] Reindex from files, and an edited file picked up.
- [ ] Ranking cases.
- [ ] Recall:
  - the note's content and order;
  - no repeat in the same session;
  - nothing below the threshold;
  - off when `memory.recall` is false.
- [ ] Superseded and expired memories left out everywhere.
- [ ] The caps on the index and on pinned bodies.
- [ ] A Handoff found by `memory_search { kind: "handoff" }`, never recalled.
- [ ] Records pass both checks.

## Comments
