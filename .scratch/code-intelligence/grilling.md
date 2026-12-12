# Milestone eleven, Semantic code intelligence: grilling

Started 2026-12-12 from the roadmap section. Every question was answered with its default (the recommendation), at the developer's request.

## Facts found

- Search is text only: `grep`, `find`, `ls` (`src/tools/`); milestone seven adds an outline for large reads, built from text.
- Tools are fixed per session (ADR-0006); extension and MCP tools sit behind the lookup (ADR-0014).
- The evaluation runner (milestone nine) can compare arms on fixed tasks.

## Questions (answered: all defaults)

1. **Which language service.** Default: TypeScript's own `tsserver` (from the project's `node_modules/typescript`, else the one bundled with qm), spoken to over its protocol, one process per session folder, started on first use and stopped when the session ends.
2. **Which tools.** Default: Four built-in tools, resident only when the folder has a `tsconfig.json` or `.ts` files: `definition { path, line, column | symbol }`, `references { … }`, `diagnostics { path? }`, `rename { path, line, column, newName }` (a write: permission-checked like edit, applied through milestone eight's checkpoints). Their definitions are fixed at session start (ADR-0006); a folder without TypeScript gets none.
3. **Falling back.** Default: When the service fails to start or times out, each tool says so and suggests `grep`; the session goes on. Nothing silently substitutes text search for a semantic answer.
4. **Other languages.** Default: Not in this milestone. A language is added when a real project needs it, through the same four tools backed by its LSP server; the adapter interface is written now so the next one is a module, not a redesign.
5. **Measuring.** Default: An evaluation suite of cross-file tasks (rename, find callers, fix a type error) run with and without the tools; tokens, time and correctness compared.
