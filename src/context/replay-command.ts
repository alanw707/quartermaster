import { readEvents } from "../record.ts";
import { findRecord, ReprintError } from "../reprint.ts";
import { FileOutputStore, outputsDir } from "./output-store.ts";
import { PREVIEW_RULES } from "./preview.ts";
import { replay } from "./replay.ts";

/** Tokens as the app words them: 940, 12.3k, 1.2M. */
function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

const ruleList = (rules: readonly string[]) => (rules.length ? rules.join(", ") : "none");

/**
 * `qm replay <session> [--off <rule>]... [--only <rule>]`: what a recorded
 * session sent, and what it would have sent with other preview rules, from
 * its record and its stored outputs alone (milestone seven). Prints the
 * estimated tokens for both and the verification beside them. Returns the
 * exit code: 2 when the record does not verify, since a saving measured on
 * it means nothing.
 */
export async function replayCommand(args: string[]): Promise<number> {
  const session = args.find((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"));
  if (!session) throw new ReprintError("usage: qm replay <session> [--off <rule>]... [--only <rule>]");
  const valueOf = (i: number) => {
    const value = args[i + 1];
    if (!value || value.startsWith("--")) throw new ReprintError(`${args[i]} needs a rule name`);
    if (!PREVIEW_RULES[value]) throw new ReprintError(`no preview rule "${value}"; there are: ${Object.keys(PREVIEW_RULES).join(", ")}`);
    return value;
  };
  const off: string[] = [];
  let only: string | undefined;
  args.forEach((arg, i) => {
    if (arg === "--off") off.push(valueOf(i));
    else if (arg === "--only") only = valueOf(i);
    else if (arg.startsWith("--")) throw new ReprintError(`unknown option ${arg}`);
  });
  if (only && off.length) throw new ReprintError("give --off or --only, not both");

  const path = findRecord(session);
  const events = readEvents(path);
  const sessionId = String(events.find((event) => event.type === "session_start")?.sessionId ?? session);
  const store = new FileOutputStore(outputsDir(sessionId));
  const recorded = replay(events, store);
  const rules = only ? [only] : recorded.recordedRules.filter((rule) => !off.includes(rule));
  const result = replay(events, store, { preview: rules });

  const { replayed, missing } = result.results;
  console.log(`Session ${sessionId}: ${result.requests.length} requests, ${replayed + missing} tool results${missing ? ` (${missing} with no stored output, left as recorded)` : ""}.`);
  console.log(`  recorded rules (${ruleList(result.recordedRules)}): ≈ ${tokens(result.total.recordedTokens)} tokens sent in all`);
  const difference = result.total.tokens - result.total.recordedTokens;
  const percent = result.total.recordedTokens ? Math.round((difference / result.total.recordedTokens) * 100) : 0;
  const sign = difference > 0 ? "+" : difference < 0 ? "-" : "±";
  console.log(`  replayed rules (${ruleList(result.rules)}): ≈ ${tokens(result.total.tokens)} tokens, ${sign}${tokens(Math.abs(difference))} (${sign}${Math.abs(percent)}%)`);
  if (missing && replayed === 0) console.log("  This record has no stored outputs (it is from before they were kept), so only rules that need none can be measured.");

  const { requestFailures, notReproduced } = result.verification;
  if (requestFailures.length || notReproduced.length) {
    for (const failure of requestFailures) console.error(`qm: request ${failure.index} does not verify: ${failure.reason}.`);
    if (notReproduced.length) console.error(`qm: the recorded rules do not reproduce ${notReproduced.length} tool result(s): ${notReproduced.join(", ")}.`);
    console.error(`  The figures above cannot be trusted: ${path}`);
    return 2;
  }
  console.log(`Verified: every request rebuilds byte for byte from the record${replayed ? ", and the recorded rules reproduce every stored tool result" : ""}.`);
  return 0;
}
