# Spec: milestone eleven, Semantic code intelligence

Status: spec written 2026-12-12 from `grilling.md` (every default taken, at the developer's request); tickets 01–05 not started.

Labels: ready-for-agent

## Problem Statement

The model finds code by text. A rename across files is a dozen greps and edits, a missed caller is a broken build, and type errors are found only by running the typecheck.

## Solution

- Four TypeScript-backed tools (definition, references, diagnostics, rename) through tsserver, present when the folder holds TypeScript, failing over visibly to text search, with renames applied through checkpoints.
- An adapter interface for later languages.
- An evaluation against text search alone.

## User Stories

1. As a developer, I want the model to find a symbol's definition and references exactly, so that it does not miss callers a text search would.
2. As a developer, I want diagnostics on demand, so that the model sees type errors without running the full typecheck.
3. As a developer, I want a safe cross-file rename, permission-checked and checkpointed, so that a rename is one reviewed change.
4. As a developer, I want a visible fallback to text search when the service is unavailable, so that the session never stalls or silently guesses.
5. As a developer, I want these tools compared with text search on fixed tasks, so that I know they pay for themselves.

## Implementation Decisions

- `src/code/tsserver.ts`: a client for tsserver's protocol (stdin/stdout JSON), started lazily, one per folder, killed with the session.
- `src/code/adapter.ts`: `LanguageAdapter { definition, references, diagnostics, rename }`; TypeScript is the only one.
- Tools in `src/tools/` (`definition`, `references`, `diagnostics`, `rename`), prompt files under `prompts/tools/`; included at start when TypeScript is present.
- `rename` returns the edits, goes through the permission check as one write with a diff per file, and is applied with milestone eight's checkpointed writes.

## Testing Decisions

- A fixture TypeScript project: definition, references, diagnostics and a cross-file rename that passes `tsc`.
- Fallback: a folder whose tsserver cannot start returns the fallback message.
- Evaluation: the suite with and without the tools on the fake provider; live runs in the manual check.

## Out of Scope

Languages other than TypeScript; refactors beyond rename; code actions.

## Further Notes

- ADR-0025: code intelligence tools are resident only where their language is present, and fall back visibly. Written in ticket 01.
- New GLOSSARY terms: Language Service.
