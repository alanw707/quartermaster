/** One item of a session's exchange, as the record holds it. */
import { count, shownCall } from "../format.ts";
import { Markdown } from "./markdown.tsx";
import { DialogLine } from "./dialog.tsx";
import { FullOutput, ToolCard, type ToolResult } from "./tool-card.tsx";

/**
 * The results to show inside their call's card, by tool call id: every
 * `tool_result` among `items` whose `tool_call` is there too. A result
 * without its call (none in a well-formed record) still shows on its own.
 */
export function resultsInCards(items: readonly any[]): Map<string, ToolResult> {
  const calls = new Set(items.filter((item) => item?.kind === "tool_call").map((item) => item.toolCallId));
  const results = new Map<string, ToolResult>();
  for (const item of items) {
    if (item?.kind === "tool_result" && calls.has(item.toolCallId)) results.set(item.toolCallId, item.inner ? { ...item, name: item.inner } : item);
  }
  return results;
}

/** A recorded exchange: each item in order, a tool call's result inside its card. */
export function ExchangeList({ items }: { items: readonly any[] }) {
  const results = resultsInCards(items);
  return (
    <>
      {items.map((item) => (
        <ExchangeItem item={item} results={results} />
      ))}
    </>
  );
}

/** How a queued message the loop took is named (milestone five, ticket 05). */
export const DELIVERY = { steer: "steer", followUp: "follow-up" } as const;

/** One item. `results` are those shown in their call's card (`resultsInCards`); such a result renders nothing of its own. */
export function ExchangeItem({ item, results }: { item: any; results?: ReadonlyMap<string, ToolResult> }) {
  switch (item.kind) {
    case "user":
      // A message Quartermaster wrote (the Handoff drafting instruction) carries its own label.
      return (
        <div class={`item user${item.requestedBy ? " quartermaster" : ""}`}>
          <div class="who">{item.label ?? (item.delivery ? `you (${DELIVERY[item.delivery as "steer" | "followUp"]})` : "you")}</div>
          <pre>{item.text}</pre>
        </div>
      );
    case "reply":
      return (
        <div class="item reply">
          <div class="who">{`model${item.stopReason === "error" || item.stopReason === "aborted" ? ` (${item.stopReason})` : ""}`}</div>
          <Markdown text={item.text} />
          {item.errorMessage && <p class="error">{item.errorMessage}</p>}
        </div>
      );
    case "tool_call":
      return <ToolCard {...shownCall(item)} previous={item.previous} result={results?.get(item.toolCallId)} />;
    case "permission":
      // A read-only tool's decision (ticket 04) says nothing its card does not.
      if (item.how === "read_only") return null;
      return (
        <div class="item meta">
          {`${item.inner ?? item.name}: ${item.decision} (by ${item.how === "yolo" ? "yolo" : item.by})`}
          {/* An "always" answer's rule, in the command line's words (cli-output.ts describeRule). */}
          {item.saved &&
            `; always allowed from now on: ${item.saved.prefix !== undefined ? `${item.saved.tool} commands starting with "${item.saved.prefix}"` : `every ${item.saved.tool} call`}, saved in ${item.saved.file}`}
        </div>
      );
    case "tool_result":
      if (results?.has(item.toolCallId)) return null;
      return (
        <div class="item">
          <FullOutput result={item} />
        </div>
      );
    case "interrupt":
      return <div class="item meta">{`turn ${item.turn} interrupted during ${item.during ?? "?"}`}</div>;
    case "warning":
      return <div class="item warning">{item.text}</div>;
    case "turn_usage": {
      const t = item.tokens;
      return (
        <div class="item meta">
          {`turn ${item.turn}: ${count(t.input)} input, ${count(t.output)} output, ${count(t.cacheRead)} cached-read, ${count(t.cacheWrite)} cache-write; ${item.costText}`}
        </div>
      );
    }
    case "dialog":
      // An extension's dialog or notification (milestone five, ticket 04).
      return <DialogLine item={item} />;
    case "session_end":
      return <div class="item meta">{`session ended (${item.reason})`}</div>;
    case "continued":
      // Ticket 06: the session was continued after the end above it.
      return (
        <div class="item continued" role="separator" aria-label={item.label}>
          <span>{item.label}</span>
        </div>
      );
    default:
      return <div class="item meta">{JSON.stringify(item)}</div>;
  }
}
