# 06: The Combined view and accepting

**What to build:** each worker's diff, verdict, cost; conflicts between workers highlighted; Accept applies by milestone eight's patching (conflicts stop visibly); Discard on a yes; the chief's checks after an accept.

**Blocked by:** 04, milestone eight 05

**Covers stories:** 8, 9

**Status:** done (2026-12-11). One list of workers under a delegate card (`ui/components/workers.tsx`: Job n, model, status, Open worker, Inspector, Combined view, Cancel while running; `worker-links.tsx` merged into it). The drawer's Workers tab is the Combined view (`ui/components/combined.tsx`); core in `src/workers/combined.ts` (worker files from the start head, pairwise conflicts, accept as a restore turned around), routes in `src/serve/combined-api.ts`. The chief's record gets `file_changed { by: "worker", toolCallId: "accept-<worker id>" }` per applied file, then `worker_accepted`; Discard records `worker_discarded`. Tests: `test/combined.test.ts`, `test/ui-combined.test.ts`.
