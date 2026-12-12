# 06: The before/after report

**What to build:** Fixed tasks (noisy tests, repeated reads, edits, long conversations); replay estimates, then live runs; `report.md` and the adoption decision per change.

**Blocked by:** 01–05

**Covers stories:** 6

**Status:** done apart from the live runs (2026-12-12). Built: the four fixed tasks (`evals/token-efficiency/tasks/`, a fixed-hash repository from `make-repo.ts`, each task proved by tsc, the tests and its own check); the replay estimates (`src/eval/replay-estimates.ts`, `qm eval estimate-changes <run>`); the report (`src/eval/report.ts`, `qm eval report <baseline> [<change run>...] [--estimate] [--min-trials N] [--out file]`) with the adoption rule as a pure function (`src/eval/adoption.ts`) and the changes as a table (`src/eval/changes.ts`). `report.md` is generated over the fake provider only: its figures prove the plumbing, not the changes. Left: the live runs on a real model (the commands are at the end of `report.md` and in the suite's README), and the pending rows (tool interfaces, history summary, full history) when ticket 05's other halves are merged.
