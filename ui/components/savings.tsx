import { useEffect, useState } from "preact/hooks";
import type { Savings } from "../../src/context/savings.ts";
import { api, ApiProblem } from "../api.ts";
import { count, percent } from "../format.ts";

type Report = Savings | null | undefined;

// Never delay the normal view or surface an optional report failure as a broken session.
export function useSavings(id: string, n?: number, enabled = true): Report {
  const path = "/api/sessions/" + encodeURIComponent(id) + (n ? "/requests/" + n : "") + "/savings";
  const [loaded, setLoaded] = useState<{ path: string; data: Report }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    async function load(retry: boolean) {
      try {
        const data = await api<Savings>(path, { signal: controller.signal });
        if (!controller.signal.aborted) setLoaded({ path, data });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (retry && error instanceof ApiProblem && error.status === 503) {
          timer = setTimeout(() => load(false), 500);
        } else setLoaded({ path, data: null });
      }
    }
    let timer = setTimeout(() => load(true), 140);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [path, enabled]);
  return !enabled ? null : loaded?.path === path ? loaded.data : undefined;
}

export function SavingsLine({ data }: { data: Report }) {
  if (!data) return <p class="facts">{data === null ? "Context savings unavailable" : "Estimating context savings…"}</p>;
  const saved = data.preview + data.reference + data.summary;
  const u = data.usage;
  const input = u ? u.input + u.cached + u.written : 0;
  const used = input + (u?.output ?? 0);
  const matched = u?.saved ?? 0;
  const comparable = used > 0 && input + matched > 0 && (!data.missing || matched !== 0);
  const reduction = (actual: number) => percent(Math.abs(matched) / (actual + matched)) + (matched < 0 ? " more" : "");
  const subset = u && u.requests < data.requests;
  return <details class="context-savings">
    <summary>Context savings · <strong class={saved > 0 ? "ok" : undefined}>
      {data.missing && !saved ? "Incomplete" : "≈ " + count(Math.abs(saved)) + (saved < 0 ? " extra tokens" : " tokens saved")}
    </strong>{data.requests > 1 && " across " + count(data.requests) + " requests"}
      {comparable && u && <> · ≈ {reduction(used)} {subset ? `on ${u.requests} of ${data.requests} requests` : "overall"}</>}
      {(data.missing > 0 || subset) && " · partial"}</summary>
    {u && used > 0 && <>
      <p>{count(used)} tokens used{subset && " on requests with reported usage"} · {count(input)} input + {count(u.output)} output</p>
      <p class="facts">Input includes {count(u.input)} direct · {count(u.cached)} cache read · {count(u.written)} cache write.
        {!u.cacheReported && " Cache breakdown incomplete."}</p>
      {comparable && <p>Estimated reduction: {reduction(input)} input · {reduction(used)} including output.
        {` ${count(used + matched)} estimated without known savings → ${count(used)} used, holding output constant.`}</p>}
    </>}
    {subset && <p class="facts">Usage unavailable for {data.requests - u.requests} of {data.requests} requests. Percentages exclude those requests.</p>}
    {u && !comparable && <p class="facts">No reliable percentage available for this comparison.</p>}
    {data.toolText && data.toolText.original > 0 && <p>Tool text · {count(data.toolText.original)} original → {count(data.toolText.sent)} sent
      {saved > 0 && <strong class="ok"> · {percent(saved / data.toolText.original)} less</strong>}</p>}
    {data.retrieval && <p>≈ {count(Math.abs(data.retrieval.net))} net {data.retrieval.net < 0 ? "extra tokens" : "tokens saved"} after subtracting {count(data.retrieval.overhead)} for result_search arguments, full results and resident or retrieved definitions across requests. Excludes shared catalogue costs and extra turns.</p>}
    <p>Tool previews {count(data.preview)} · References and repeats {count(data.reference)} · History summaries {count(data.summary)}</p>
    <p class="facts">Compared with sending full tool text and unsummarized history on each recorded request, including retries.
      Cached input still counts as sent. Excludes images, cross-session handoffs and tools never sent.
      Estimates use o200k_base{data.approximateSize && " and a character estimate for large outputs"}. These are input tokens, not a billing credit.</p>
    {data.missing > 0 && <p class="facts">Some original outputs were unavailable. Their preview savings are excluded.</p>}
  </details>;
}

export function SessionSavings({ id }: { id: string }) {
  return <SavingsLine data={useSavings(id)} />;
}

export function SavedCell({ data, seqs }: { data: Report; seqs?: number[] }) {
  if (!seqs?.length) return <td class="num muted">—</td>;
  if (!data) return <td class="num muted">{data === null ? "n/a" : "…"}</td>;
  const entries = seqs.map(seq => data.bySeq[seq]);
  if (entries.some(row => !row || row.missing)) return <td class="num muted" title="Original unavailable">n/a</td>;
  const saved = entries.reduce((sum, row) => sum + row!.preview + row!.reference + row!.summary, 0);
  return <td class={saved > 0 ? "num ok" : "num"} title="Estimated text tokens omitted on this request">{count(saved)}</td>;
}
