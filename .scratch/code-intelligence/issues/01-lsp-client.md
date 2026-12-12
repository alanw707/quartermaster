# 01: The language server client

**What to build:** `src/code/lsp.ts`, a Language Server Protocol client (JSON-RPC over stdio, `Content-Length` framing; start with `initialize`, requests with a timeout, `didOpen`/`didChange`/`didClose` from disk, `shutdown`/`exit`, a crashed server reported and restartable); `src/code/adapter.ts`, the `LanguageAdapter` interface (`definition`, `references`, `diagnostics`, `rename` → edits, `filesChanged`, `stop`; 1-based positions for the model, LSP's 0-based UTF-16 inside); `src/code/typescript.ts`, the TypeScript adapter over TypeScript 7's `tsc --lsp --stdio` (the project's own TypeScript 7, else the harness's), one server per project root, started lazily; a fixture project under `test/fixtures/code/`; ADR-0025.

The spec first said tsserver. TypeScript 7, the native port this repository is on, ships no `tsserver.js`; its compiler serves the Language Server Protocol instead (ADR-0025).

**Blocked by:** none

**Covers stories:** 1, 4

**Status:** done. `test/lsp.test.ts`: framing, positions, finding TypeScript, the real TypeScript 7 server on the fixture (definition across files, references, diagnostics with the deliberate error's position, a rename's edits in five files, a crashed server restarted), and a stand-in server for the lifecycle (crash with exit code and stderr, stop, timeout, pushed diagnostics, no server).
