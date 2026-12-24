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
    let timer = setTimeout(() => load(true), n ? 140 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [path, enabled]);
  return !enabled ? null : loaded?.path === path ? loaded.data : undefined;
}

export function SavingsLine({ data, session = false }: { data: Report; session?: boolean }) {
  const [method, setMethod] = useState(false);
  if (!data) return <p class="facts">{data === null ? "Context savings unavailable" : "Estimating context savings…"}</p>;
  const gross = data.preview + data.reference + data.summary;
  const saved = data.retrieval?.net ?? gross;
  // Nothing saved and nothing missing: said in two words, not as a row of zeros.
  const none = !gross && !data.missing && !data.retrieval;
  const u = data.usage;
  const input = u ? u.input + u.cached + u.written : 0;
  const used = input + (u?.output ?? 0);
  const subset = u && u.requests < data.requests;
  // Retrieval overhead covers every request. Never charge all of it to a subset.
  const matched = (u?.saved ?? 0) - (data.retrieval?.overhead ?? 0);
  const incompleteNet = !!(data.missing && data.retrieval);
  const comparable = !incompleteNet && !(subset && data.retrieval) && used > 0 && input + matched > 0 && (!data.missing || matched !== 0);
  const change = (actual: number) => percent(Math.abs(matched) / (actual + matched));
  const reduction = (actual: number) => change(actual) + (matched < 0 ? " more" : "");
  return <details class={session ? "context-savings session-savings" : "context-savings"}>
    <summary>{session ? "Context savings" : "This request"} · {none ? <span class="muted">{session ? "none yet" : "nothing saved"}</span> : <><strong class={!incompleteNet && saved > 0 ? "ok" : undefined}>
      {session && comparable && !subset && !data.missing && matched !== 0 &&
        change(input) + (matched > 0 ? " less input · " : " more input · ")}
      {incompleteNet || (data.missing && !saved) ? "Incomplete" : "≈ " + count(Math.abs(saved)) + (saved < 0 ? " extra tokens" : " tokens saved")}
    </strong>{data.requests > 1 && " across " + count(data.requests) + " requests"}
      {comparable && u && matched !== 0 && (!session || subset || data.missing > 0) && <> · ≈ {reduction(used)} {subset ? `on ${u.requests} of ${data.requests} requests` : "overall"}</>}
      {(data.missing > 0 || subset) && " · partial"}</>}</summary>
    {(session || data.retrieval) && <div class="saving-breakdown">
      {([["Tool previews", data.preview], ["References and repeats", data.reference], ["History summaries", data.summary],
      ] as const).map(([label, amount]) =>
          amount !== 0 && <div key={label}><span>{label}</span><strong>{count(amount)}</strong></div>)}
      {data.retrieval && <>
        <div><span>{incompleteNet ? "Known gross savings" : "Gross savings"}</span><strong>{count(gross)}</strong></div>
        <div><span>Retrieval overhead</span><strong>{count(-data.retrieval.overhead)}</strong></div>
      </>}
    </div>}
    {u && used > 0 && <p>{count(used)} tokens used{subset && " on requests with reported usage"} · {count(input)} input + {count(u.output)} output</p>}
    {subset && <p class="facts">Usage unavailable for {data.requests - u.requests} of {data.requests} requests. Percentages exclude those requests.</p>}
    {u && !comparable && <p class="facts">No reliable percentage available for this comparison.</p>}
    {data.toolText && data.toolText.original > 0 && <p>Tool text · {count(data.toolText.original)} original → {count(data.toolText.sent)} sent
      {data.toolText.original > data.toolText.sent && <strong class="ok"> · {percent(1 - data.toolText.sent / data.toolText.original)} less</strong>}</p>}
    {data.missing > 0 && <p class="facts">Some original outputs were unavailable. Their preview savings are excluded.</p>}
    <button type="button" class="small" aria-expanded={method} onClick={() => setMethod(!method)}>How savings are estimated</button>
    <div class="savings-method" hidden={!method}>
      {u && used > 0 && <p class="facts">Input includes {count(u.input)} direct · {count(u.cached)} cache read · {count(u.written)} cache write.
        {!u.cacheReported && " Cache breakdown incomplete."}</p>}
      {comparable && <p>{reduction(input)} input · {reduction(used)} including output.
        {` ${count(used + matched)} estimated without known savings → ${count(used)} used, holding output constant.`}</p>}
      {data.retrieval && <p class="facts">Net of {count(data.retrieval.overhead)} retrieval tokens. Excludes shared catalogue costs and extra turns.</p>}
      <p class="facts">Compared with sending full tool text and unsummarized history on each request, including retries.
        Cached input counts as sent. Excludes images, handoffs and avoided calls.
        Estimates use o200k_base{data.approximateSize && " and a character estimate for large outputs"}. Actual costs depend on provider pricing and caching.</p>
    </div>
  </details>;
}

export function SessionSavings({ id }: { id: string }) {
  return <SavingsLine session data={useSavings(id)} />;
}

export function SavedCell({ data, seqs }: { data: Report; seqs?: number[] }) {
  if (!seqs?.length) return <td class="num muted">—</td>;
  if (!data) return <td class="num muted">{data === null ? "n/a" : "…"}</td>;
  const entries = seqs.map(seq => data.bySeq[seq]);
  if (entries.some(row => !row || row.missing)) return <td class="num muted" title="Original unavailable">n/a</td>;
  const saved = entries.reduce((sum, row) => sum + row!.preview + row!.reference + row!.summary, 0);
  return <td class={saved > 0 ? "num ok" : "num"} title="Estimated text tokens omitted on this request">{count(saved)}</td>;
}
