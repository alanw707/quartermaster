import { expect, test } from "bun:test";
import { decideAdoption, type AdoptionInput, type LiveSide } from "../src/eval/adoption.ts";
import { CHANGES, changeOfRun, setArgs, setWords } from "../src/eval/changes.ts";
import { parseOverride } from "../src/eval/run.ts";

/**
 * The adoption decision (milestone 7B, ticket 06), pure: adopted only when the cost per verified task falls with
 * the pass rate unchanged or better, no evidence lost and no permission changed, on enough trials of one model and
 * revision; and the table of changes the report judges.
 */

const side = (verified: number, costPerVerified: number | undefined, trials = 12, minTrialsPerTask = 3): LiveSide => ({
  trials,
  verified,
  minTrialsPerTask,
  ...(costPerVerified !== undefined ? { costPerVerified } : {}),
});

const live = (baseline: LiveSide, candidate: LiveSide, more: Partial<NonNullable<AdoptionInput["live"]>> = {}): NonNullable<AdoptionInput["live"]> => ({
  baseline,
  candidate,
  sameModel: true,
  sameHarness: true,
  permissionChanges: [],
  costProblems: [],
  ...more,
});

const good = (): AdoptionInput => ({ evidence: { verified: true, lost: 0 }, live: live(side(10, 0.5), side(10, 0.4)), minTrials: 3 });

test("adopted: cheaper per verified task, the pass rate the same, nothing lost, no permission changed", () => {
  const result = decideAdoption(good());
  expect(result.decision).toBe("adopt");
  expect(result.reasons[0]).toContain("cost per verified task fell 20% with the pass rate unchanged");
  // A better pass rate as well.
  expect(decideAdoption({ ...good(), live: live(side(9, 0.5), side(11, 0.45)) }).reasons[0]).toContain("pass rate up");
  // A change that takes nothing out of a result needs no evidence check.
  expect(decideAdoption({ ...good(), evidence: "not applicable" }).decision).toBe("adopt");
});

test("not adopted: the cost per verified task did not fall", () => {
  for (const cost of [0.5, 0.6]) {
    const result = decideAdoption({ ...good(), live: live(side(10, 0.5), side(10, cost), { costWords: (n) => `${n.toFixed(2)} USD` }) });
    expect(result.decision).toBe("do not adopt");
    expect(result.reasons[0]).toBe(`cost per verified task did not fall: 0.50 USD → ${cost.toFixed(2)} USD`);
  }
});

test("a pass rate down blocks it, however much cheaper", () => {
  const result = decideAdoption({ ...good(), live: live(side(10, 0.5), side(9, 0.1)) });
  expect(result.decision).toBe("do not adopt");
  expect(result.reasons).toEqual(["pass rate down: 83% → 75%"]);
});

test("evidence lost blocks it, on any number of trials, and with no live run", () => {
  const lost = decideAdoption({ ...good(), evidence: { verified: true, lost: 2 } });
  expect(lost.decision).toBe("do not adopt");
  expect(lost.reasons[0]).toStartWith("evidence lost: replay shows 2 failing test(s)");
  expect(decideAdoption({ evidence: { verified: true, lost: 1 }, minTrials: 3 }).decision).toBe("do not adopt");
  expect(decideAdoption({ ...good(), evidence: { verified: true, lost: 1 }, live: live(side(1, 0.5, 1, 1), side(1, 0.1, 1, 1)) }).decision).toBe("do not adopt");
});

test("a permission changed blocks it", () => {
  const result = decideAdoption({ ...good(), live: live(side(10, 0.5), side(10, 0.4), { permissionChanges: ["the run sets permissionLevel"] }) });
  expect(result).toEqual({ decision: "do not adopt", reasons: ["permission changed: the run sets permissionLevel"] });
});

test("not enough evidence: no live run, too few trials, another model or revision, no estimate, records that do not verify", () => {
  const cases: [AdoptionInput, string][] = [
    [{ evidence: { verified: true, lost: 0 }, minTrials: 3 }, "no live run yet"],
    [{ ...good(), live: live(side(4, 0.5, 4, 1), side(4, 0.4, 4, 1)) }, "1 trial(s) of some task; a decision needs 3 per task on each side"],
    [{ ...good(), live: live(side(10, 0.5), side(10, 0.4), { sameModel: false }) }, "the runs are not on one provider and model"],
    [{ ...good(), live: live(side(10, 0.5), side(10, 0.4), { sameHarness: false }) }, "the runs are not of one harness revision"],
    [{ live: live(side(10, 0.5), side(10, 0.4)), minTrials: 3 }, "no replay estimate, so no check that evidence survives"],
    [{ ...good(), evidence: { verified: false, lost: 0 } }, "the replayed records do not verify, so the evidence check cannot be trusted"],
    [{ ...good(), live: live(side(0, undefined), side(0, undefined)) }, "no verified task in the change's run, so no cost per verified task"],
    [{ ...good(), live: live(side(10, 0.5), side(10, 0.4), { costProblems: ["no price for copilot"] }) }, "the cost per verified task cannot be compared: no price for copilot"],
  ];
  for (const [input, reason] of cases) {
    const result = decideAdoption(input);
    expect(result.decision).toBe("not enough evidence");
    expect(result.reasons).toContain(reason);
  }
  // On too few trials a pass rate down, or a cost that did not fall, is not yet against the change.
  const few = decideAdoption({ ...good(), live: live(side(1, 0.5, 1, 1), side(0, undefined, 1, 1)) });
  expect(few.decision).toBe("not enough evidence");
  expect(few.reasons).toContain("pass rate down: 100% → 0%");
});

test("the changes: each switched on by settings qm eval run takes, found in a run by its overrides; none pending", () => {
  expect(CHANGES.map((c) => c.id)).toEqual(["summarisers", "masking", "result-search", "interface-short", "interface-file", "history-summary", "history-full", "handoffs"]);
  for (const change of CHANGES.filter((c) => !c.pending && !c.notMeasurable)) {
    const args = setArgs(change);
    const overrides = Object.fromEntries(args.filter((_, i) => i % 2 === 1).map((text) => [parseOverride(text).key, parseOverride(text).value]));
    expect(overrides).toEqual(change.set);
    expect(changeOfRun({ settings: { trials: 1, permissionLevel: "yolo", keep: false, overrides } as never })).toBe(change);
  }
  expect(setWords(CHANGES[0]!)).toBe(`--set 'summarisers=["bun-test","tsc","collapse"]'`);
  expect(setWords(CHANGES[2]!)).toBe("--set tools.result_search=true");
  expect(changeOfRun({ settings: { trials: 1, permissionLevel: "yolo", keep: false } })).toBe("baseline");
  expect(changeOfRun({ settings: { trials: 1, permissionLevel: "yolo", keep: false, overrides: { "code.enabled": false } } })).toBeUndefined();
  // Every change built: none is pending now that ticket 05's arms are on this branch.
  expect(CHANGES.filter((c) => c.pending).map((c) => c.id)).toEqual([]);
  expect(CHANGES.filter((c) => c.notMeasurable).map((c) => c.id)).toEqual(["handoffs"]);
});
