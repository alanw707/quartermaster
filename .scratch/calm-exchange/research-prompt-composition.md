# Prompt composition review (v0.4.19)

Pinned baseline: `3554078dcbf276835ea8aebd9321838265da3afb` (`origin/main`, `v0.4.19`). Independent source reviews checked loading and provider delivery; their older readable checkout was cross-checked against the pinned provenance implementation (`src/prompt-provenance.ts`, `src/prompts.ts`, `src/inspect.ts`).

| Source | What actually reaches the model |
| --- | --- |
| `SYSTEM.md`, `APPEND_SYSTEM.md` | Built-in/user/project replacement, then user and project appends in order. `src/prompts.ts` renders the system string once per session. |
| `AGENTS.md` / `CLAUDE.md` | User and root-to-project rules, with fallback and ordered rendered text. `src/prompts.ts`; ADR-0012. |
| `SKILL.md` | Generated catalogue of available skills (no bodies) at start. Slash commands send expansions as user messages; explicit reads return tool results. `src/skills.ts`, `src/runner.ts`. |
| Memory Markdown | Startup selection from the index; built-in default is pins-first when automatic recall is enabled. Recall is a separate recorded message; explicit search/get produces tool results. `src/memory/session.ts`, `src/runner.ts`, ADR-0015 and README's current policy. |
| `HANDOFF.md` / `HANDOFF-RULES.md` | Drafting instruction can be sent in the old session; rules render locally as fallback. The chosen Handoff reaches the new session as a user message. `src/handoff.ts`. |
| `tools/*.md`, extension descriptions | Resident tool definitions or discovered schemas in tool-search output. `src/prompts.ts`, `src/lookup.ts`, `src/runner.ts`. |

## Decision

Keep one provider system string. Pi's Anthropic adapter uses a cache-marked text block, Chat Completions a system/developer message, normal Responses a leading system/developer item, and Codex top-level `instructions`. Copilot selects one of the supported wires (`src/gateway.ts`; Pi 0.73.1 provider adapters). Sending new blocks or roles changes payload and can change caching; do not combine that experiment with attribution.

For the built-in composition, separate independently editable persona, environment/base text, generated skill catalogue, actual instruction files, and startup memory. Preserve existing custom `SYSTEM.md` as a whole-base override and existing append/placeholder semantics. Record actual rendered spans; show verified sent parts in Preview, Inspector and Context Usage. Treat recorded recall separately from startup memory, and do not infer memory from prose/tool output or modify recall selection. Memory entries already use Markdown; don't duplicate them in a master facts file. Retain the previous wire format and order, with only an intentional default persona wording change if applied. No prompt reload in an active/continued session.

Verify fixed fake-provider bytes/hash and cache counts, custom override and append order, missing/invalid spans, startup vs recall, UTF-16 offsets, and user/project scope. Measure a representative default against the existing local token budget and keep estimates separate from provider totals and cache behavior. Defer per-fragment cache experiments and independent request accounting/savings.
