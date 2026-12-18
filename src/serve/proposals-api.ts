import { decideProposal, reviewProposal, pendingProposals, ProposalError } from "../proposals.ts";
import { body } from "./live-api.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Improvement Proposals (milestone five, ticket 10), for the drawer's Proposals tab.
 *
 *   GET  /api/proposals                           → { proposals: { sessionId, cwd, model, endedAt, proposal }[] }:
 *                                                   every proposal of an ended session with no decision, newest session first
 *   POST /api/proposals/:sessionId/:proposalId    { decision: "accept" | "reject", after?, verificationToken? } → 200 { decision }:
 *                                                   `after`, with accept, is the developer's edit of the file's text.
 *                                                   400 for an edit that makes an unusable memory file; 404 for no such
 *                                                   session or proposal; 409 once decided, while the session runs, or when
 *                                                   the files changed since it was proposed.
 */
export function addProposalRoutes(router: Router): void {
  router.get("/api/proposals", async () => json({ proposals: await pendingProposals() }));

  // Read-only preview. A verification decision must match this exact review.
  router.post("/api/proposals/:sessionId/:proposalId/review", async ({ request, params }) => {
    const { after } = await body(request);
    if (after !== undefined && typeof after !== "string") throw new ApiError(400, "Expected edited text");
    try {
      return json(reviewProposal(params.sessionId!, params.proposalId!, after));
    } catch (error) {
      if (error instanceof ProposalError) throw new ApiError(error.status, error.message);
      throw error;
    }
  });

  router.post("/api/proposals/:sessionId/:proposalId", async ({ request, params }) => {
    const { decision, after, verificationToken } = await body(request);
    if (verificationToken !== undefined && (decision !== "accept" || typeof verificationToken !== "string" || !verificationToken)) throw new ApiError(400, "Verification requires acceptance and a review token");
    if (decision !== "accept" && decision !== "reject") throw new ApiError(400, 'name a decision: "accept" or "reject"');
    if (after !== undefined && (typeof after !== "string" || decision !== "accept")) throw new ApiError(400, "an edited text is a string, sent with accept");
    try {
      const event = decideProposal(params.sessionId!, params.proposalId!, decision === "accept" ? "accepted" : "rejected", after, verificationToken);
      return json({ decision: event });
    } catch (error) {
      if (error instanceof ProposalError) throw new ApiError(error.status, error.message);
      throw error;
    }
  });
}
