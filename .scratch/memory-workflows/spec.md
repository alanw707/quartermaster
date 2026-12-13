# Spec: milestone thirteen, Project memory and reusable workflows

Status: spec written 2026-12-12 from `grilling.md` (every default taken, at the developer's request); tickets 01–05 done (2026-12-12) on `milestone-thirteen`; a manual check with real models is left to the developer.

Labels: ready-for-agent

## Problem Statement

Memory holds facts with no provenance, no approval and no sign of staleness; and multi-stage work (spec, build, review) relies on the model remembering the stages and never skipping a check or an approval.

## Solution

- Memories gain source sessions, approval and last verification; stale and conflicting ones are flagged.
- Workflows of explicit stages with checks and approval gates, recorded, carried across Handoffs.

## User Stories

1. As a developer, I want each memory to name the sessions it came from, whether I approved it and when it was last verified, so that I can trust it or not.
2. As a developer, I want stale or conflicting decisions flagged, so that an outdated decision is noticed before it misleads.
3. As a developer, I want to trace and correct a decision from its memory, so that fixing it is one place.
4. As a developer, I want workflows of stages, checks and approval gates, so that a process cannot be skipped by a confident model.
5. As a developer, I want a workflow to resume after a Handoff with its pending approval intact, so that long work keeps its gates.

## Implementation Decisions

- Memory front matter: `source`, `approved`, `verified`, `retired`; the index carries them; recall marks unapproved and stale.
- `staleMemories(index, fileHashes, now)` (pure); conflicts proposed by the retrospective as Improvement Proposals of kind `memory_conflict`.
- `src/workflows/`: parse workflow files; `workflow_stage { name, stage, status, checks, approval }` events; the gate as an app prompt and CLI question, recorded.
- The Handoff template gains the workflow state; `startFromHandoff` restores it.

## Testing Decisions

- Pure: workflow parsing and stage transitions; stale detection.
- The done-when: a feature workflow hands off mid-stage with an approval pending; the new session shows the same pending approval and cannot pass it without the developer.
- An outdated decision is traced to its source session and corrected in the Memory view.

## Out of Scope

Embeddings and graph links for memory (Later); shared team memory.

## Further Notes

- ADR-0027: workflows are files with gates; a Skill cannot pass a gate. Written in ticket 01.
- New GLOSSARY terms: Workflow, Stage, Gate.
