import { useEffect, useState } from "preact/hooks";
import { api } from "../api.ts";
import type { SessionDetail } from "../../src/serve/sessions-api.ts";
import { ExchangeList } from "./exchange.tsx";

/** Render prior conversation without duplicating handoff prompts, drafts or tool payloads.
 * Older segments load only on demand. No history is injected into the model. */
export function EarlierMessages({ from, visited = [] }: { from?: string; visited?: string[] }) {
  const [prior, setPrior] = useState<SessionDetail>();
  const [missing, setMissing] = useState(false);
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!from || visited.includes(from)) return;
    let active = true;
    api<SessionDetail>(`/api/sessions/${encodeURIComponent(from)}`).then(
      data => active && setPrior(data),
      () => active && setMissing(true),
    );
    return () => { active = false; };
  }, [from]);
  if (!from || visited.includes(from)) return null;
  if (missing) return <p class="muted">Earlier messages are unavailable.</p>;
  if (!prior) return null;
  const items = [];
  for (const item of prior.exchange) {
    if (item.kind === "user" && item.requestedBy) break;
    if (item.kind === "team_update" || item.kind === "reply" || (item.kind === "user" && !item.by && item.source !== "handoff")) items.push(item);
  }
  return <div class="conversation-history">
    {prior.session.autoFrom && (more
      ? <EarlierMessages from={prior.session.autoFrom} visited={[...visited, from]}/>
      : <button type="button" onClick={() => setMore(true)}>Show earlier messages</button>)}
    <ExchangeList items={items} />
  </div>;
}
