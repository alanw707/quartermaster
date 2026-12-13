import { expect, test } from "bun:test";
import { notVerifiedWords, unverifiedByCall, verificationLine, type CheckView, type VerdictView } from "../ui/state/verification.ts";

// The footer's Verification line and the "Not verified" mark's words (milestone nine, ticket 05). Pure.

const check = (name: string, outcome: CheckView["outcome"], outcomeWords: string): CheckView => ({ name, command: `run ${name}`, required: true, outcome, outcomeWords });
const view = (checks: CheckView[], verified = false, whyNot: string[] = []): VerdictView => ({ checks, verified, whyNot, changed: true, turns: [] });

test("the footer line: verified, failing, stale, not run, and nothing without checks", () => {
  expect(verificationLine(view([]))).toBeUndefined();
  expect(verificationLine(view([check("a", "pass", "passed")], true))).toEqual({ words: "Verified", state: "verified" });
  expect(verificationLine(view([check("a", "pass", "passed"), check("b", "fail-known", "failed (known)")], true))).toEqual({ words: "Verified · 1 known failure", state: "verified" });
  expect(verificationLine(view([check("a", "pass", "passed"), check("b", "fail-new", "failed (new)"), check("c", "stale", "stale")]))).toEqual({
    words: "1 of 3 checks pass · b failed (new)",
    state: "failing",
  });
  expect(verificationLine(view([check("a", "timeout", "timed out"), check("b", "fail-new", "failed (new)")]))!.words).toBe("0 of 2 checks pass · a timed out · 1 more");
  expect(verificationLine(view([check("a", "pass", "passed"), check("b", "stale", "stale")]))).toEqual({ words: "Checks stale", state: "stale" });
  expect(verificationLine(view([check("a", "skipped", "not run")]))).toEqual({ words: "Checks not run", state: "not-run" });
  expect(verificationLine(view([check("a", "pass", "passed")], false, ["no required checks"]))!.words).toBe("Not verified · no required checks");
});

test("the mark: its words, and the unverified turns by the calls that changed files", () => {
  expect(notVerifiedWords({ whyNot: ["tests failed (new)", "lint stale"] })).toBe("Not verified · tests failed (new); lint stale");
  const byCall = unverifiedByCall({
    turns: [
      { toolCallIds: ["a", "b"], verified: false, whyNot: ["x stale"] },
      { toolCallIds: ["c"], verified: true, whyNot: [] },
    ],
  });
  expect([...byCall.keys()]).toEqual(["a", "b"]);
  expect(unverifiedByCall(undefined).size).toBe(0);
});
