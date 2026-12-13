/**
 * Verification in the app (milestone nine, ticket 05): the footer's one quiet line, the
 * "Not verified" mark's words and which turn it goes on, worked out apart from the views
 * so bun test reaches them. The verdict itself is the core's (`GET /api/sessions/:id/verdict`).
 */
import type { CheckView, TurnVerdict, VerdictView } from "../../src/checks/view.ts";

export type { CheckRunView, CheckView, TurnVerdict, VerdictView } from "../../src/checks/view.ts";

/** What the footer line says, and its look: verified, failing, stale or not run. */
export type VerificationLine = { words: string; state: "verified" | "failing" | "stale" | "not-run" };

const FAILING = new Set(["fail-new", "fail-preexisting", "timeout", "missing"]);

const checkWords = (check: CheckView) => `${check.name} ${check.outcomeWords}`;

/**
 * The footer's Verification line: "Verified", "2 of 3 checks pass · typecheck failed (new)",
 * "Checks stale" or "Checks not run". Undefined for a session with no checks: nothing to say.
 */
export function verificationLine(view: VerdictView): VerificationLine | undefined {
  const checks = view.checks;
  if (checks.length === 0) return undefined;
  if (view.verified) {
    const known = checks.filter((check) => check.outcome === "fail-known").length;
    return { words: known > 0 ? `Verified · ${known} known ${known === 1 ? "failure" : "failures"}` : "Verified", state: "verified" };
  }
  const failing = checks.filter((check) => FAILING.has(check.outcome));
  if (failing.length > 0) {
    const passing = checks.filter((check) => check.outcome === "pass").length;
    const more = failing.length > 1 ? ` · ${failing.length - 1} more` : "";
    return { words: `${passing} of ${checks.length} ${checks.length === 1 ? "check passes" : "checks pass"} · ${checkWords(failing[0]!)}${more}`, state: "failing" };
  }
  if (checks.some((check) => check.outcome === "stale")) return { words: "Checks stale", state: "stale" };
  if (checks.some((check) => check.outcome === "skipped")) return { words: "Checks not run", state: "not-run" };
  return { words: `Not verified · ${view.whyNot.join("; ")}`, state: "not-run" };
}

/** The mark under a turn's final reply: "Not verified · tests failed (new)". */
export const notVerifiedWords = (turn: Pick<TurnVerdict, "whyNot">) => `Not verified · ${turn.whyNot.join("; ")}`;

/** The unverified turns by each call of theirs that changed files: a turn whose calls include one gets the mark. */
export function unverifiedByCall(view: Pick<VerdictView, "turns"> | undefined): Map<string, TurnVerdict> {
  const byCall = new Map<string, TurnVerdict>();
  for (const turn of view?.turns ?? []) if (!turn.verified) for (const id of turn.toolCallIds) byCall.set(id, turn);
  return byCall;
}
