import type { RequestSummary } from "./session-types.ts";
import type { TurnUsage } from "./cost.ts";

/** Coverage counts units of work. It never converts or combines money. */
export function priceCoverage(turns: readonly TurnUsage[]) {
  let replies = 0, pricedReplies = 0, tokens = 0, pricedTokens = 0, notionalReplies = 0;
  let estimated = false, cacheUnknown = false;
  for (const turn of turns) {
    if (!(turn.requests > 0)) continue;
    const t = turn.tokens;
    // Input excludes cache reads and writes in Quartermaster's normalised usage.
    const total = t.input + t.cacheRead + t.cacheWrite + t.output;
    replies += turn.requests;
    tokens += total;
    estimated ||= turn.countedLocally;
    cacheUnknown ||= turn.cacheReported === false;
    if (!turn.cost) continue;
    pricedReplies += turn.requests;
    pricedTokens += total;
    if (turn.cost.notional || turn.notional) notionalReplies += turn.requests;
  }
  return { replies, pricedReplies, tokens, pricedTokens, notionalReplies, estimated, cacheUnknown };
}

export type PriceCoverage = ReturnType<typeof priceCoverage>;

/** The Inspector counts attempts, including retries. A missing reply is outside
 * turn pricing. Keep its request bytes and distinguish it from zero usage. */
export function requestActivity(requests: readonly Pick<RequestSummary, "byteLength" | "failed" | "retry" | "tokens">[]) {
  let failed = 0, retries = 0, failedWithoutUsage = 0, bytes = 0, missingBytes = 0;
  for (const request of requests) {
    if (request.failed) {
      failed++;
      if (!request.tokens) failedWithoutUsage++;
    }
    if (request.retry) retries++;
    if (request.byteLength === null) missingBytes++;
    else bytes += request.byteLength;
  }
  return { requests: requests.length, failed, retries, failedWithoutUsage, bytes, missingBytes };
}
