/**
 * The adoption decision (milestone 7B, ticket 06), pure: a change is adopted only if the cost per verified task
 * falls with the pass rate unchanged or better, no evidence lost and no permission changed, on live runs of one
 * model and one revision with enough trials. Otherwise it is "do not adopt" when the evidence is against it, or
 * "not enough evidence" when there is too little to say.
 */

export type Decision = "adopt" | "do not adopt" | "not enough evidence";

/** One side of a live comparison, over the tasks both runs ran unchanged. */
export type LiveSide = {
  trials: number;
  /** Trials that ended verified (outcome `completed`). */
  verified: number;
  /** The fewest trials any task had. */
  minTrialsPerTask: number;
  /** The cost per verified task in the one cost unit both sides share; undefined when not comparable. */
  costPerVerified?: number;
};

export type AdoptionInput = {
  /**
   * What replay says about evidence: `lost` items (failing tests, compiler errors) the change would have left
   * out, and whether the records verified. "not applicable" for a change that takes nothing out of a result;
   * undefined when it applies and no estimate was made.
   */
  evidence?: { verified: boolean; lost: number } | "not applicable";
  live?: {
    baseline: LiveSide;
    candidate: LiveSide;
    /** Both runs on one provider and model, by one harness commit. */
    sameModel: boolean;
    sameHarness: boolean;
    /** Why the permissions differ between the runs; empty when they do not. */
    permissionChanges: string[];
    /** Why the cost per verified task cannot be compared (more than one unit, an unpriced provider); empty when it can. */
    costProblems: string[];
    /** Missing evidence or unmatched conditions that prevent a live comparison. */
    comparisonProblems?: string[];
    /** A cost in words, for the reasons; default the number. */
    costWords?: (amount: number) => string;
  };
  /** The fewest trials per task, on either side, a decision needs. */
  minTrials: number;
};

export type AdoptionResult = { decision: Decision; reasons: string[] };

const rate = (side: LiveSide) => (side.trials === 0 ? 0 : side.verified / side.trials);
const percent = (n: number) => `${(n * 100).toFixed(0)}%`;

/** The decision and its reasons, the deciding one first. */
export function decideAdoption(input: AdoptionInput): AdoptionResult {
  const against: string[] = [];
  const unknown: string[] = [];
  const evidence = input.evidence;
  if (evidence === undefined) unknown.push("no replay estimate, so no check that evidence survives");
  else if (evidence !== "not applicable") {
    if (evidence.lost > 0) against.push(`evidence lost: replay shows ${evidence.lost} failing test(s) or error(s) the recorded results showed and the change does not`);
    else if (!evidence.verified) unknown.push("the replayed records do not verify, so the evidence check cannot be trusted");
  }
  const live = input.live;
  if (!live) unknown.push("no live run yet");
  else {
    unknown.push(...(live.comparisonProblems ?? []));
    if (live.permissionChanges.length > 0) against.push(`permission changed: ${live.permissionChanges.join("; ")}`);
    if (!live.sameModel) unknown.push("the runs are not on one provider and model");
    if (!live.sameHarness) unknown.push("the runs are not of one harness revision");
    const fewest = Math.min(live.baseline.minTrialsPerTask, live.candidate.minTrialsPerTask);
    if (fewest < input.minTrials) unknown.push(`${fewest} trial(s) of some task; a decision needs ${input.minTrials} per task on each side`);
    const [a, b] = [rate(live.baseline), rate(live.candidate)];
    const enough = !live.comparisonProblems?.length && fewest >= input.minTrials && live.sameModel && live.sameHarness;
    if (b < a) (enough ? against : unknown).push(`pass rate down: ${percent(a)} → ${percent(b)}`);
    if (live.candidate.verified === 0) unknown.push("no verified task in the change's run, so no cost per verified task");
    else if (live.baseline.verified === 0) unknown.push("no verified task in the baseline, so no cost per verified task to compare");
    else if (live.costProblems.length > 0) unknown.push(`the cost per verified task cannot be compared: ${live.costProblems.join("; ")}`);
    else if (live.baseline.costPerVerified === undefined || live.candidate.costPerVerified === undefined) unknown.push("no cost recorded, so no cost per verified task");
    else {
      const [ca, cb] = [live.baseline.costPerVerified, live.candidate.costPerVerified];
      const words = live.costWords ?? String;
      if (cb >= ca) (enough ? against : unknown).push(`cost per verified task did not fall: ${words(ca)} → ${words(cb)}`);
    }
  }
  // Evidence lost and a permission changed are against the change on any number of trials; a pass rate down or a
  // cost not falling only on enough trials of one model and revision.
  if (against.length > 0) return { decision: "do not adopt", reasons: [...against, ...unknown] };
  if (unknown.length > 0) return { decision: "not enough evidence", reasons: unknown };
  const [ca, cb] = [live!.baseline.costPerVerified!, live!.candidate.costPerVerified!];
  return {
    decision: "adopt",
    reasons: [`cost per verified task fell ${percent((ca - cb) / ca)} with the pass rate ${rate(live!.candidate) > rate(live!.baseline) ? "up" : "unchanged"}, no evidence lost and no permission changed`],
  };
}
