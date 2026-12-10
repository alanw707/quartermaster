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

**Status:** done

**Covers stories:** 33–41

- [x] Fixture memory sets for user and project.
- [x] Reindex from files, and an edited file picked up.
- [x] Ranking cases.
- [x] Recall:
  - the note's content and order;
  - no repeat in the same session;
  - nothing below the threshold;
  - off when `memory.recall` is false.
- [x] Superseded and expired memories left out everywhere.
- [x] The caps on the index and on pinned bodies.
- [x] A Handoff found by `memory_search { kind: "handoff" }`, never recalled.
- [x] Records pass both checks.

## Comments

- **2026-12-09, done** (branch `claude/m5-ticket-09-memory-240bd5`).
  - **Where:** `src/memory/files.ts` (frontmatter, ids, the two folders), `src/memory/index.ts` (`MemoryIndex`: `index.db`, FTS5 with the `porter unicode61` tokenizer, BM25 weights 4/2/1 for description/tags/body), `src/memory/session.ts` (`{{memory}}`, recall, what was seen), `src/tools/memory.ts` and their prompt files. `qm memory reindex` is in `cli.ts`.
  - **The hooks into the session are small:** `Session` makes a `SessionMemory` beside the tools, passes `memory` to `sessionPrompts`, records `session_start.memory: { index, pinned }` (each `{ id, path, hash }`), and in `turn` puts the recall note before the prompt only when the message is `typedByDeveloper` (not a drafting message, not a started session's Handoff). The note is its own `user_message` with `by: "memory"` and `memories`. Extension, skill and steering messages must not come through that path, or must pass a marker.
  - **Threshold:** `RECALL_THRESHOLD = 1`. On the fixture set a clear match scores 2 to 9, and a match on one or two common words scores about 0.8. BM25's idf in FTS5 is floored near zero for a word in half the documents or more, so a nearly empty index recalls little. That is by design, and the week of use should say whether it is too strict. The threshold is judged on BM25 relevance alone; strength only orders what passes it.
  - **Strength:** `score = bm25 × (1 + 0.25 × ln(1 + uses))`. Uses are recall notes, and `memory_get` calls whose result read the memory (a failed one counts neither as a use nor as seen), in records of the last 90 days. The index caches each record by size and modification time, and parses only the lines that can matter.
  - **Scope:** one `index.db` serves every project. A project's memories are found only from its folder, and a Handoff only from its session's folder. Expiry is judged at query time against the local date. A superseded memory stays in the table, to track its file, but is out of FTS.
  - **`memory_get`** on a superseded memory names its successor; on an expired one, the day it expired. It also reads a Handoff by `handoff-<session id>`.
  - **A damaged `index.db`** is deleted and rebuilt. A failure to open it leaves the session without memory, with a notice.
  - **Default `SYSTEM.md`** gains the memory line and `{{memory}}` after `{{instructions}}`. `fillPlaceholders` now drops one blank line when a line that emptied sat between two, so no double gap is left.
  - **"Both checks":** ticket 03's per-message rebuild check does not exist yet. `test/memory.test.ts` has a local `expectRecordPassesBothChecks` (hash verification, plus the request's messages equal the record's message events one for one) that ticket 03 can replace.
  - **The compiled `qm.exe`:** `QM_CLI=dist/qm.exe bun test test/memory.test.ts` passes, so `bun:sqlite` FTS5 works inside the executable.
  - **Review fixes:** memory files are matched by path as Windows compares it, so a folder named in other letter case does not break the refresh. The index version is checked again under the write lock. The ids behind strength and "seen" are bare ids, shared across layers and projects. That only matters for hand-named files without the hash suffix.
  - **Merged with ticket 01** (`claude/m5-extensible-spec-6a60bf`). The tools are sent as the built-ins, then the memory tools, then the extension tools. `session_start` carries `memory`, then `extensions`.
  - **For tickets 05, 06 and 10:** recall is gated on `typedByDeveloper` in `Session.turn`. A steering, skill or extension message that reaches `turn()` must pass a marker, or take another path, so that it is not recalled against. Ticket 10's write path should call `MemoryIndex.refresh(cwd)` after writing a file.
