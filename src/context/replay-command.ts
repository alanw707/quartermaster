import { readEvents } from "../record.ts";
import { findRecord, ReprintError } from "../reprint.ts";
import { FileOutputStore, outputsDir } from "./output-store.ts";
import { PREVIEW_RULES } from "./preview.ts";
import { recordedRules, replay } from "./replay.ts";
import { AVAILABLE_SUMMARISERS, withSummarisers } from "./summarisers.ts";
import { DEFAULT_MASKING_SETTINGS } from "./masking.ts";
import { DEFAULT_HISTORY_SETTINGS } from "./summary.ts";

/** Tokens as the app words them: 940, 12.3k, 1.2M. */
function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

const ruleList = (rules: readonly string[]) => (rules.length ? rules.join(", ") : "none");

/**
 * `qm replay <session> [--off <rule>]... [--on <summariser>]... [--only <rule>] [--mask <share> | --summarise <share>] [--keep <n>]`:
 * what a recorded session sent, and what it would have sent with other preview
 * rules (`--on` adds a summariser where the setting puts it, after `slice`;
 * milestone 7B), or with old tool outputs masked past a share of the context limit
 * (ADR-0020; `--keep`: the newest results never masked, 10 when left out), or with the older messages sent as
 * one summary past a share (ADR-0028, an experiment; `--keep`: the newest messages never summarised, 20 when left out), from
 * its record and its stored outputs alone (milestone seven). Prints the
 * estimated tokens for both and the verification beside them. Returns the
 * exit code: 2 when the record does not verify, since a saving measured on
 * it means nothing.
 */
export async function replayCommand(args: string[]): Promise<number> {
  const session = args.find((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"));
  if (!session) throw new ReprintError("usage: qm replay <session> [--off <rule>]... [--on <summariser>]... [--only <rule>] [--mask <share> | --summarise <share>] [--keep <n>]");
  const valueOf = (i: number) => {
    const value = args[i + 1];
    if (!value || value.startsWith("--")) throw new ReprintError(`${args[i]} needs a rule name`);
    if (!PREVIEW_RULES[value]) throw new ReprintError(`no preview rule "${value}"; there are: ${Object.keys(PREVIEW_RULES).join(", ")}`);
    return value;
  };
  const off: string[] = [];
  const on: string[] = [];
  let only: string | undefined;
  let share: number | undefined;
  let keep: number | undefined;
  let summarise: number | undefined;
  args.forEach((arg, i) => {
    if (arg === "--off") off.push(valueOf(i));
    else if (arg === "--on") {
      const name = valueOf(i);
      if (!AVAILABLE_SUMMARISERS.includes(name)) throw new ReprintError(`--on adds a summariser, and "${name}" is not one; there are: ${AVAILABLE_SUMMARISERS.join(", ")}`);
      on.push(name);
    }
    else if (arg === "--only") only = valueOf(i);
    else if (arg === "--mask") {
      share = Number(args[i + 1]);
      if (!(share > 0 && share <= 1)) throw new ReprintError("--mask needs a share of the context limit above 0 and at most 1, such as 0.3");
    } else if (arg === "--summarise") {
      summarise = Number(args[i + 1]);
      if (!(summarise > 0 && summarise <= 1)) throw new ReprintError("--summarise needs a share of the context limit above 0 and at most 1, such as 0.3");
    } else if (arg === "--keep") {
      keep = Number(args[i + 1]);
      if (!(Number.isInteger(keep) && keep >= 1)) throw new ReprintError("--keep needs a whole number above zero, such as 10");
    } else if (arg.startsWith("--")) throw new ReprintError(`unknown option ${arg}`);
  });
  if (only && (off.length || on.length)) throw new ReprintError("give --off and --on, or --only, not both");
  if (share !== undefined && summarise !== undefined) throw new ReprintError("give --mask or --summarise, not both: each is measured against the session as recorded");

  const path = findRecord(session);
  const events = readEvents(path);
  const sessionId = String(events.find((event) => event.type === "session_start")?.sessionId ?? session);
  const store = new FileOutputStore(outputsDir(sessionId));
  // Only the recorded rules are needed of the session as recorded; the replay below reports on both.
  const recorded = recordedRules(events);
  const rules = only ? [only] : withSummarisers(recorded.filter((rule) => !off.includes(rule)), on);
  if (summarise !== undefined && events.some((event) => event.type === "history_summarised")) {
    throw new ReprintError(`session ${sessionId} already summarised its history, so --summarise cannot be measured against it`);
  }
  const result = replay(events, store, {
    preview: rules,
    ...(share !== undefined ? { masking: { contextShare: share, keep: keep ?? DEFAULT_MASKING_SETTINGS.keep } } : {}),
    ...(summarise !== undefined ? { summarising: { contextShare: summarise, keep: keep ?? DEFAULT_HISTORY_SETTINGS.keep } } : {}),
  });

  const { replayed, missing } = result.results;
  console.log(`Session ${sessionId}: ${result.requests.length} requests, ${replayed + missing} tool results${missing ? ` (${missing} with no stored output, left as recorded)` : ""}.`);
  console.log(`  recorded rules (${ruleList(result.recordedRules)}): ≈ ${tokens(result.total.recordedTokens)} tokens sent in all`);
  const difference = result.total.tokens - result.total.recordedTokens;
  const percent = result.total.recordedTokens ? Math.round((difference / result.total.recordedTokens) * 100) : 0;
  const sign = difference > 0 ? "+" : difference < 0 ? "-" : "±";
  const masked = result.masking;
  const summaries = result.summaries;
  const withMasking = masked ? `, masking past ${Math.round(masked.contextShare * 100)}%` : summaries ? `, summaries past ${Math.round(summaries.contextShare * 100)}%` : "";
  console.log(`  replayed rules (${ruleList(result.rules)}${withMasking}): ≈ ${tokens(result.total.tokens)} tokens, ${sign}${tokens(Math.abs(difference))} (${sign}${Math.abs(percent)}%)`);
  if (masked && masked.limit === null) console.log("  Masking could not be judged: the record holds no context limit.");
  else if (masked) {
    const n = masked.batches.length;
    console.log(`  masking: ${n} batch${n === 1 ? "" : "es"}${n ? ", each breaking the cache once" : ` (no request passed ${Math.round(masked.contextShare * 100)}% of the ${tokens(masked.limit!)} limit with enough to mask)`}`);
    for (const batch of masked.batches) console.log(`    before request ${batch.beforeRequest}: ${batch.masked} tool output${batch.masked === 1 ? "" : "s"} as references, ≈ ${tokens(batch.savedTokens)} tokens off each later request`);
  }
  if (summaries && summaries.limit === null) console.log("  Summaries could not be judged: the record holds no context limit.");
  else if (summaries) {
    const n = summaries.batches.length;
    console.log(`  summaries: ${n}${n ? `, each breaking the cache once` : ` (no request passed ${Math.round(summaries.contextShare * 100)}% of the ${tokens(summaries.limit!)} limit with enough to summarise)`}`);
    for (const batch of summaries.batches) console.log(`    before request ${batch.beforeRequest}: the first ${batch.messages} messages as one summary, ≈ ${tokens(batch.savedTokens)} tokens off that request`);
  }
  if (missing && replayed === 0) console.log("  This record has no stored outputs (it is from before they were kept), so only rules that need none can be measured.");

  const { requestFailures, notReproduced, plan } = result.verification;
  // The session's own context plan, planned again with the runner's planner. A record from an older qm may have planned otherwise.
  if (plan && plan.mismatchBefore === null) console.log(`  context plan: the planner reproduces the ${plan.decisions} recorded masking and summary decision${plan.decisions === 1 ? "" : "s"}`);
  else if (plan) console.log(`  context plan: the planner decides differently from the record before request ${plan.mismatchBefore} (${plan.decisions} recorded, ${plan.reproduced} planned); a record from an older qm may have planned by older rules`);
  if (requestFailures.length || notReproduced.length) {
    for (const failure of requestFailures) console.error(`qm: request ${failure.index} does not verify: ${failure.reason}.`);
    if (notReproduced.length) console.error(`qm: the recorded rules do not reproduce ${notReproduced.length} tool result(s): ${notReproduced.join(", ")}.`);
    console.error(`  The figures above cannot be trusted: ${path}`);
    return 2;
  }
  console.log(`Verified: every request rebuilds byte for byte from the record${replayed ? ", and the recorded rules reproduce every stored tool result" : ""}.`);
  return 0;
}
