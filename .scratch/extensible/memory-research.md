# Agent memory: what open-source projects do

Researched 2026-12-09 for milestone five's memory, from primary sources (READMEs, docs, papers). A summary, not quotes.

| Project | Model | Writes | Retrieval | Storage | Forgetting |
| --- | --- | --- | --- | --- | --- |
| [Letta / MemGPT](https://docs.letta.com/guides/agents/memory-blocks) | Core blocks always in context (labelled, char-capped); archival store; recall of all messages | The agent edits blocks itself through tools | Blocks always present; archival and conversation searched through tools | Database; newer CLI uses a git-backed filesystem | Evicts messages under pressure; "sleep-time" agents consolidate |
| [mem0](https://github.com/mem0ai/mem0) ([paper](https://arxiv.org/html/2504.19413)) | Flat facts scoped by user, agent and run (session) | Paper: ADD/UPDATE/DELETE/NOOP against the top-10 similar. Current open source: ADD-only | Vector + BM25 + entity matching, fused | Vector database | Optional `expiration_date` |
| [Zep / Graphiti](https://github.com/getzep/graphiti) | Temporal graph: episodes, entities, facts with validity windows | LLM extraction; changed facts are invalidated, never deleted | Embeddings + BM25 + graph, reranked; point-in-time queries | Graph database | None; invalidation only |
| [LangMem](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/) | Semantic (collections, or one profile updated in place), episodic, procedural | On the hot path (tools) or in the background (reflection when idle) | Key, semantic search, filters; strength from recency and use | LangGraph store | Consolidation and invalidation |
| [Cognee](https://github.com/topoteretes/cognee) | Graph + chunks | `remember` into a session store, then `improve` distils lessons into permanent memory | Graph, vector or code | Local, or Postgres | Explicit `forget` |
| [A-MEM](https://arxiv.org/abs/2502.12110) | Zettelkasten notes with keywords, tags, context and links | Each new note links to neighbours and evolves their tags and context | Vector | ChromaDB | Evolution only |
| [Basic Memory](https://github.com/basicmachines-co/basic-memory) | Markdown files as the truth; observations and wikilink relations | AI through tools, humans in an editor; sync keeps the index current | SQLite full text + vectors; graph traversal | Files + derived SQLite | None |
| [claude-mem](https://github.com/thedotmack/claude-mem) | Observations compressed from tool calls | An observer model, from hooks; a summary at session end | Progressive disclosure: compact index → timeline → full records by id | SQLite FTS5 + Chroma | None |
| [Claude Code](https://code.claude.com/docs/en/memory) | `CLAUDE.md` (human) + auto memory: a `MEMORY.md` index, one line per memory, and typed topic files | The model, during work; skips what the code or CLAUDE.md already says | The index loads at start; topic files are read on demand | Files | Manual |
| [OpenAI Codex / ChatGPT](https://help.openai.com/en/articles/8590148-memory-faq) | Saved memories; chat history as a separate recall layer | In the background, only once a chat has been idle; short and active chats are skipped | Injected into new sessions | Service | Consolidation model; rules belong in AGENTS.md |

## Ideas taken (see the grilling, round 4)

- **The pinned tier is an index** (Claude Code): pin one line per memory, so the model knows what exists. Whole memories are not pinned.
- **Progressive disclosure** (claude-mem): the automatic recall note lists matches compactly, and the body is fetched on request.
- **Reconciliation** (mem0 paper): for each candidate, the retrospective sees the nearest existing memories and chooses add, update, supersede or nothing.
- **Supersede, don't delete** (Graphiti): an updated memory keeps its old file, marked `supersededBy`.
- **Types and "don't save what is derivable"** (Claude Code, LangMem).
- **Expiry** (mem0): an optional `expires` field.
- **Strength from the record** (LangMem): how often a memory was recalled and used, counted from session records.
- **Never from an unfinished session** (Codex): memories are proposed only at the end.

## On replacing a Handoff with memory

Every system keeps working state apart from long-term memory:

- Letta's scratchpad block versus its archival store;
- mem0's run scope versus its user scope;
- Cognee's session store, distilled later;
- Codex, which waits until a chat is idle so work in progress never becomes memory.

Work-in-progress state belongs to one session, must be read whole and in order, goes stale in hours, and must not be lost to a ranking miss. Top-k retrieval cannot guarantee any of that, and stale "currently doing X" facts would pollute later searches.
