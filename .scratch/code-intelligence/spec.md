# Spec: milestone eleven, Semantic code intelligence

Status: spec written 2026-12-12 from `grilling.md` (every default taken, at the developer's request); tickets 01–05 done; the real with-and-without comparison is part of the manual check. Ticket 01 found TypeScript 7 has no tsserver: the language service is spoken to over the Language Server Protocol (ADR-0025).

Labels: ready-for-agent

## Problem Statement

The model finds code by text. A rename across files is a dozen greps and edits, a missed caller is a broken build, and type errors are found only by running the typecheck.

## Solution

- Four TypeScript-backed tools (definition, references, diagnostics, rename) through TypeScript 7's language server (`tsc --lsp --stdio`), present when the folder holds TypeScript, failing over visibly to text search, with renames applied through checkpoints.
- An adapter interface for later languages.
- An evaluation against text search alone.

## User Stories

1. As a developer, I want the model to find a symbol's definition and references exactly, so that it does not miss callers a text search would.
2. As a developer, I want diagnostics on demand, so that the model sees type errors without running the full typecheck.
3. As a developer, I want a safe cross-file rename, permission-checked and checkpointed, so that a rename is one reviewed change.
4. As a developer, I want a visible fallback to text search when the service is unavailable, so that the session never stalls or silently guesses.
5. As a developer, I want these tools compared with text search on fixed tasks, so that I know they pay for themselves.

## Implementation Decisions

- `src/code/lsp.ts`: a Language Server Protocol client (JSON-RPC over stdio), started lazily, one server per project root, stopped with the session. TypeScript 7 ships no tsserver; its compiler serves LSP (ADR-0025).
- `src/code/adapter.ts`: `LanguageAdapter { definition, references, diagnostics, rename, filesChanged, stop }`, positions 1-based in code points for the model; `LspAdapter` implements it over any language server.
- `src/code/typescript.ts`: TypeScript is the only language: present with a tsconfig.json, jsconfig.json or `typescript` in package.json; the server is the project's own TypeScript 7, else the harness's.
- Tools in `src/code/tools.ts` (`definition`, `references`, `diagnostics`, `rename`), prompt files under `prompts/tools/`; resident right before `delegate` when TypeScript is present at start; a continued session keeps the tools it recorded (ADR-0006).
- `rename` returns the edits, goes through the permission check as one write with a diff per file, and is applied with milestone eight's checkpointed writes.

## Testing Decisions

- A fixture TypeScript project: definition, references, diagnostics and a cross-file rename that passes `tsc`.
- Fallback: a folder whose language server cannot start returns the fallback message.
- Evaluation: the suite with and without the tools on the fake provider; live runs in the manual check.
- Evaluation (ticket 05): `evals/code-intelligence`, run with `qm eval run evals/code-intelligence --label with`, then `--set code.enabled=false --label without`, then `qm eval compare`. `code.enabled` (default true) gives a new session the code tools when its folder holds TypeScript; `--set` puts any setting over every trial's and is recorded in run.json's `settings.overrides`. The real comparison, which costs money, is part of the manual check: its result decides whether the tools pay for themselves (story 5).

## Out of Scope

Languages other than TypeScript; refactors beyond rename; code actions.

## Further Notes

- ADR-0025: code intelligence tools are resident only where their language is present, and fall back visibly. Written in ticket 01.
- New GLOSSARY terms: Language Server.
