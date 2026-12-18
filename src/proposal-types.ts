/**
 * Improvement Proposals' kinds and shapes (proposals.ts, ADR-0015), apart from it, so the review
 * it loads (proposal-review.ts) shares them without importing it (scripts/check-imports.ts fails on
 * any import cycle, type-only ones included). Each is re-exported from proposals.ts.
 */

export const PROPOSAL_KINDS = ["memory_add", "memory_update", "memory_supersede", "memory_remove", "memory_conflict", "file_edit"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

/** A proposal before it is recorded: what an extension hands the session to record. */
export type ProposalDraft = {
  kind: ProposalKind;
  target: string;
  before?: string;
  after: string;
  memoryId?: string;
  supersedes?: { id: string; path: string };
  why?: string;
};

/** A recorded proposal. */
export type Proposal = ProposalDraft & { id: string; by: string };
