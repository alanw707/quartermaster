/** A run picked for the next session (ADR-0037): kept while its form is open, then the session's own (`LiveSession.pick`). */
import { signal } from "@preact/signals";
import type { PlanPick } from "../../src/plan-draft.ts";

export const pendingPick = signal<PlanPick | undefined>(undefined);
