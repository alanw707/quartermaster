/**
 * The composer's context meter: a small ring and "38k / 200k", how full the
 * model's context window was at the last request (state/context-meter.ts).
 * Read again as each turn ends and as the model or window switches. A click
 * opens the drawer's Usage tab, where the turns and their parts are.
 */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api.ts";
import { levelOf, meterOf, type Meter } from "../state/context-meter.ts";
import { drawerOpen, drawerTab } from "../state/drawer.ts";
import { shortTokens } from "../state/model-menu.ts";
import type { LiveSession } from "../state/sessions.ts";

export function ContextMeter({ session }: { session: LiveSession }) {
  const busy = session.busy.value;
  const limit = session.modelChoice.value?.contextLimit?.tokens;
  const [meter, setMeter] = useState<Meter | undefined>(undefined);
  useEffect(() => {
    if (busy) return;
    let current = true;
    api(`/api/sessions/${encodeURIComponent(session.id)}/context`)
      .then((report) => current && setMeter(meterOf(report, limit)))
      // The meter is a glance, not a report: without the figures it shows nothing.
      .catch(() => current && setMeter(undefined));
    return () => {
      current = false;
    };
  }, [session.id, busy, limit]);
  // While a turn runs, the context after each response (milestone six's usage_progress), not the last turn's.
  const running = session.progress.value?.context;
  const live: Meter | undefined = busy && running ? { used: running.tokens, limit: limit ?? running.limit, share: null, level: "ok" } : undefined;
  if (live) {
    live.share = live.limit ? Math.min(1, live.used / live.limit) : null;
    live.level = levelOf(live.share);
  }
  const shown = live ?? meter;
  if (!shown) return null;
  return <MeterButton meter={shown} />;
}

function MeterButton({ meter }: { meter: Meter }) {
  const words = meter.limit ? `${shortTokens(meter.used)} / ${shortTokens(meter.limit)}` : shortTokens(meter.used);
  const percent = meter.share === null ? undefined : Math.round(meter.share * 100);
  return (
    <button
      type="button"
      class={`context-meter ${meter.level}`}
      style={{ "--share": meter.share ?? 0 }}
      title={`Context at the last request: ${meter.used.toLocaleString()} tokens${meter.limit ? ` of ${meter.limit.toLocaleString()} (${percent}%)` : ""}. Opens Usage.`}
      aria-label={`Context used: ${words}${percent === undefined ? "" : `, ${percent}%`}`}
      onClick={() => {
        drawerTab.value = "usage";
        drawerOpen.value = true;
      }}
    >
      <span class="ring" aria-hidden="true" />
      <span class="words">{words}</span>
    </button>
  );
}
