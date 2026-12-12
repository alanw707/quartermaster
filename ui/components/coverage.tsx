import { requestActivity, type PriceCoverage } from "../../src/coverage.ts";
import type { RequestSummary } from "../../src/inspect.ts";
import { count } from "../format.ts";

const units = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`;

/** Only the open session has a request list. Tree and chain totals cover their
 * recorded replies without implying that all attempted requests were priced. */
export function Coverage({ value, requests }: { value: PriceCoverage; requests?: readonly RequestSummary[] }) {
  const activity = requests?.length ? requestActivity(requests) : undefined;
  if (!value.replies && !activity) return null;
  const { pricedReplies, replies, tokens, pricedTokens } = value;
  const partial = pricedReplies < replies || !!activity?.failedWithoutUsage;
  const summary = !replies ? "No recorded reply costs"
    : pricedReplies === replies ? units(replies, "priced reply", "priced replies")
    : `Prices for ${count(pricedReplies)} of ${units(replies, "reply", "replies")}`;
  return (
    <details class={`price-coverage${partial ? " partial" : ""}`}>
      <summary>
        {summary}
        {value.notionalReplies > 0 && " · includes API estimates"}
        {activity?.failed ? ` · ${units(activity.failed, "failed request", "failed requests")}` : ""}
      </summary>
      {replies > 0 && <p>{`Prices cover ${count(pricedTokens)} of ${units(tokens, "token", "tokens")} across recorded replies.`}</p>}
      {activity && (
        <p>{[
          units(activity.requests, "request", "requests"),
          units(activity.retries, "retry", "retries"),
          activity.missingBytes === activity.requests ? "size unknown" : `${activity.missingBytes ? "at least " : ""}${count(activity.bytes)} bytes sent`,
        ].join(" · ")}</p>
      )}
      {!!activity?.failedWithoutUsage && <p>{`No usage reported for ${units(activity.failedWithoutUsage, "failed request", "failed requests")}. ${activity.failedWithoutUsage === 1 ? "Its" : "Their"} cost is unknown.`}</p>}
      {value.notionalReplies > 0 && <p>{`API-equivalent estimates cover ${units(value.notionalReplies, "reply", "replies")}. Actual subscription charges are unknown.`}</p>}
      {value.estimated && <p>Some token counts are local estimates.</p>}
      {value.cacheUnknown && <p>Where cache use was unreported, input includes any cached tokens.</p>}
    </details>
  );
}
