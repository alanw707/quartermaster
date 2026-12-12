# 07: The Session Tree

**What to build:** `sessionTree`; workers nested in the sidebar; delegate cards linking to each worker's session and Inspector; `qm cost --tree` and the Usage tab's tree total by unit.

**Blocked by:** 02

**Covers stories:** 10

**Status:** done (2026-12-11). `sessionTree` (`src/workers/tree.ts`) builds the tree from summaries, whose `brief` carries a worker's chief, call and job; `qm cost <session> --tree` and `GET /api/sessions/:id/tree` cost it per unit (`src/workers/tree-cost.ts`). The sidebar nests workers under their chief, collapsed behind "N workers, M running"; `qm serve` lists a worker running from its start (`LiveSessions.watchWorkers`) to its chief's `delegate` result. Each delegate card lists its jobs with "Open worker" and "Inspector"; the Usage tab shows the tree's total by unit for a session in a tree with workers. A worker opens in the past-session view, not a tab of its own. Tests: `test/session-tree.test.ts`, `test/tree-cost.test.ts`, `test/ui-tree.test.ts`.
