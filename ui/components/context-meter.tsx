/**
 * How full the model's context window was at the session's last request, from
 * the Context Usage Report (`GET /api/sessions/:id/context`, state/context-meter.ts),
 * for the footer's Working Line to show when no turn has reported it on this page
 * (a session opened after its last turn). Read again as each turn ends and as the
 * model or window switches.
 */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api.ts";
import { meterOf } from "../state/context-meter.ts";
import type { LiveSession } from "../state/sessions.ts";
import type { Context } from "../state/working-line.ts";

/** The context at the last request, while no turn runs; undefined before any request, or while one runs. */
export function useLastContext(session: LiveSession): Context | undefined {
  const busy = session.busy.value;
  const limit = session.modelChoice.value?.contextLimit?.tokens;
  const [context, setContext] = useState<Context | undefined>(undefined);
  useEffect(() => {
    if (busy) return;
    let current = true;
    api(`/api/sessions/${encodeURIComponent(session.id)}/context`)
      .then((report) => {
        const meter = current ? meterOf(report, limit) : undefined;
        if (current) setContext(meter && { tokens: meter.used, limit: meter.limit });
      })
      // A glance, not a report: without the figures it shows nothing.
      .catch(() => current && setContext(undefined));
    return () => {
      current = false;
    };
  }, [session.id, busy, limit]);
  return busy ? undefined : context;
}

/**
 * The composer's own context meter, retired (critique live#5): the context showed twice in the
 * footer, in two forms with two warning scales. The Working Line's figure is the one kept; this
 * renders nothing until the composer stops calling it.
 */
export function ContextMeter(_: { session: LiveSession }) {
  return null;
}
