# Spec: milestone 7B, Token efficiency across a whole task

Status: implemented and evaluated locally on 2026-12-12. See report.md for 96 live trials and the recommendation. The default interface is unchanged. Stored output search is opt-in and scoped to the current session. The one-turn suite cannot measure Handoff chains.

Labels: ready-for-agent

## Problem Statement

Milestone seven makes each request smaller, but a smaller request is not a win if the task needs more requests, more retries or more Handoffs to finish. Nothing measures cost per finished task, and the Inspector sees only one request per turn.

## Solution

- The Inspector covers every recorded request and ranks tool results by what they cost across the session.
- Command-specific summarisers return evidence (status, counts, failures, a reference), not logs, as switchable preview rules.
- Exact outputs stay outside the prompt, indexed locally and searchable by the model on demand.
- Tool interfaces and compaction strategies are compared by evaluation, by cost per verified task.
- A before/after report decides what is adopted.

## User Stories

1. As a developer, I want every recorded request in the Inspector, with missing data flagged, so that I see the whole session's cost, not one request per turn.
2. As a developer, I want tool results ranked by their cumulative cost across requests, so that I know which outputs are expensive.
3. As a developer, I want test and build output summarised to status, counts and failures with a reference to the full text, so that the model gets evidence, not logs.
4. As a developer, I want the model able to search or slice a stored output, so that it fetches what it needs instead of all of it.
5. As a developer, I want tool interfaces and compaction strategies compared on fixed tasks by cost per verified task, so that changes are adopted on evidence.
6. As a developer, I want a before/after report on fixed tasks, so that I know what each change saved and what it cost.

## Implementation Decisions

- `src/inspect.ts` gains `allRequests(events)`; the Inspector's table pages through them; missing usage is `undefined` and drawn as "not reported".
- `toolResultCosts(events)` (pure): per call, first-sent size, repeats, cumulative estimated tokens (`countTokensLocally`), by tool.
- Summarisers live beside milestone seven's preview rules (`src/context/` once it lands), each with a fixture test; a replay switch per summariser.
- The SQLite index sits behind the Output Store interface; `result_search { sha256, pattern?, lines? }` is resident.
- Interface and compaction comparisons are evaluation suites (milestone nine) under `evals/token-efficiency/`; the compaction experiment's summary is recorded (`history_summarised { range, text }`) and replayed.
- ADR-0024 before any default compaction change; none is planned in this milestone.

## Testing Decisions

- Pure: `toolResultCosts`, each summariser on recorded fixture outputs (unknown formats unchanged).
- Replay: each summariser on and off over a recorded session rebuilds requests byte for byte and reports the token difference.
- Evaluation: the three tool-interface arms run on the fake provider; the comparison's figures match the records.

## Out of Scope

Semantic ranking, embeddings, model-written summaries as a default, provider-side caching changes.

## Further Notes

- New GLOSSARY terms: Tool Result Cost, Summariser.
