/** One item of a session's exchange, as the record holds it. */
import { count } from "../format.ts";

export function ExchangeItem({ item }: { item: any }) {
  switch (item.kind) {
    case "user":
      // A message Quartermaster wrote (the Handoff drafting instruction) carries its own label.
      return (
        <div class={`item user${item.requestedBy ? " quartermaster" : ""}`}>
          <div class="who">{item.label ?? "you"}</div>
          <pre>{item.text}</pre>
        </div>
      );
    case "reply":
      return (
        <div class="item reply">
          <div class="who">{`model${item.stopReason === "error" || item.stopReason === "aborted" ? ` (${item.stopReason})` : ""}`}</div>
          <pre>{item.text}</pre>
          {item.errorMessage && <p class="error">{item.errorMessage}</p>}
        </div>
      );
    case "tool_call":
      return (
        <div class="item tool">
          <div class="who">{`[${item.name}]`}</div>
          <pre>{JSON.stringify(item.arguments, null, 2)}</pre>
        </div>
      );
    case "permission":
      return <div class="item meta">{`${item.name}: ${item.decision} (by ${item.by})`}</div>;
    case "tool_result":
      return (
        <details class={`item result${item.isError ? " failed" : ""}`}>
          <summary>{`${item.name} result${item.isError ? " (error)" : ""}: ${count(item.text.length)} characters`}</summary>
          <pre>{item.text}</pre>
        </details>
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
    case "session_end":
      return <div class="item meta">{`session ended (${item.reason})`}</div>;
    default:
      return <div class="item meta">{JSON.stringify(item)}</div>;
  }
}
