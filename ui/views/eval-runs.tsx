/**
 * Evaluation runs (milestone nine, ticket 08), a section of the Suggestions
 * view: the runs `qm eval run` wrote, newest first, each with its label,
 * model, date and outcome counts. A run opens its run.json's summary; two
 * chosen runs open their comparison, the Markdown `qm eval compare` writes,
 * the older as baseline. Every figure and sentence comes from the core
 * (`/api/eval/...`); the view only lays them out.
 */
import { useState } from "preact/hooks";
import { api } from "../api.ts";
import { localTime, messageOf } from "../format.ts";
import { go } from "../state/route.ts";
import { SessionLink, Link, useLoad } from "../components/common.tsx";
import { Markdown } from "../components/markdown.tsx";

const OUTCOMES = ["completed", "failed", "false-claim", "regression", "timeout", "error"] as const;
const words = (outcome: string) => outcome.replace("-", " ");

/** "1 completed, 1 false claim": the outcomes a run has, in order. */
const outcomeCounts = (outcomes: Record<string, number>) =>
  OUTCOMES.filter((o) => (outcomes[o] ?? 0) > 0)
    .map((o) => `${outcomes[o]} ${words(o)}`)
    .join(", ") || "no trials";

type Shown = { summary: any } | { compare: { baseline: any; candidate: any; markdown: string } } | { error: string; differentSuites?: { baseline: any; candidate: any } };

const runName = (run: any) => run.label ?? run.id;

/** The comparison's trial links ("#session/<id>") open the past-session view in this window. */
function openSessionLink(event: MouseEvent) {
  const anchor = (event.target as Element | null)?.closest?.("a");
  const href = anchor?.getAttribute("href") ?? "";
  if (!href.startsWith("#session/")) return;
  event.preventDefault();
  go({ view: "session", id: decodeURIComponent(href.slice("#session/".length)) });
}

function RunSummary({ run, path }: { run: any; path: string }) {
  return (
    <div class="eval-summary">
      <h4>{runName(run)}</h4>
      <dl class="figures">
        <dt>Run</dt>
        <dd>{run.id}</dd>
        <dt>Model</dt>
        <dd>{`${run.provider}/${run.model}`}</dd>
        <dt>Suite</dt>
        <dd>{run.suite}</dd>
        <dt>Harness</dt>
        <dd>{`${run.harness.version} (${run.harness.commit})`}</dd>
        <dt>Started</dt>
        <dd>{localTime(run.startedAt)}</dd>
        <dt>Outcomes</dt>
        <dd>{outcomeCounts(run.totals.outcomes)}</dd>
        <dt>run.json</dt>
        <dd>{path}</dd>
      </dl>
      <ul class="eval-trials">
        {run.trials.map((t: any) => (
          <li>
            <strong>{`${t.task} #${t.trial}`}</strong>
            {`: ${words(t.outcome)} (${t.why}) `}
            {t.sessionId && <SessionLink id={t.sessionId} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function EvalRuns() {
  const listed = useLoad(() => api("/api/eval/runs").then((body) => ({ body }), (error) => ({ error: messageOf(error) })));
  const [chosen, setChosen] = useState<string[]>([]);
  const [shown, setShown] = useState<Shown>();
  if (!listed) return null;
  if ("error" in listed)
    return (
      <section id="eval-runs">
        <h3>Evaluation runs</h3>
        <p class="error" role="alert">
          {listed.error}
        </p>
      </section>
    );
  const runs: any[] = listed.body.runs;

  const open = (id: string) =>
    api(`/api/eval/runs/${encodeURIComponent(id)}`).then(
      (body) => setShown({ summary: body }),
      (error) => setShown({ error: messageOf(error) }),
    );
  const compare = (any = false) => {
    // The older of the two is the baseline.
    const [baseline, candidate] = runs.filter((r) => chosen.includes(r.id)).sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
    const query = `baseline=${encodeURIComponent(baseline.id)}&candidate=${encodeURIComponent(candidate.id)}${any ? "&any=1" : ""}`;
    void api(`/api/eval/compare?${query}`).then(
      (body) => setShown({ compare: { baseline, candidate, markdown: body.markdown } }),
      (error) => setShown({ error: messageOf(error), ...(baseline.suite !== candidate.suite ? { differentSuites: { baseline, candidate } } : {}) }),
    );
  };
  const toggle = (id: string, on: boolean) => setChosen((now) => (on ? [...now.filter((x) => x !== id), id].slice(-2) : now.filter((x) => x !== id)));

  return (
    <section id="eval-runs" aria-labelledby="eval-runs-heading">
      <h3 id="eval-runs-heading">Evaluation runs</h3>
      {runs.length === 0 ? (
        <p class="muted">
          {"No evaluation runs yet: "}
          <code>qm eval run &lt;suite&gt;</code>
          {` writes them to ${listed.body.dir}.`}
        </p>
      ) : (
        <>
          <p class="facts">Open a run for its trials, or choose two and compare them: the older is the baseline.</p>
          {listed.body.skipped.map((s: any) => (
            <p class="notice">{`skipped ${s.id}: ${s.reason}`}</p>
          ))}
          <ul class="eval-runs">
            {runs.map((run) => (
              <li class="eval-run" data-run={run.id}>
                <input
                  type="checkbox"
                  aria-label={`Choose ${runName(run)}`}
                  checked={chosen.includes(run.id)}
                  onChange={(event) => toggle(run.id, event.currentTarget.checked)}
                />
                <Link action={() => void open(run.id)}>{runName(run)}</Link>
                <span class="muted">{` · ${run.provider}/${run.model} · ${localTime(run.startedAt)} · `}</span>
                <span class="eval-outcomes">{outcomeCounts(run.outcomes)}</span>
              </li>
            ))}
          </ul>
          <button type="button" disabled={chosen.length !== 2} onClick={() => compare()}>
            Compare
          </button>
        </>
      )}
      {shown && (
        <div id="eval-shown">
          {"error" in shown ? (
            <>
              <p class="error" role="alert">
                {shown.error}
              </p>
              {shown.differentSuites && (
                <button type="button" onClick={() => compare(true)}>
                  Compare anyway
                </button>
              )}
            </>
          ) : "summary" in shown ? (
            <RunSummary run={shown.summary.run} path={shown.summary.path} />
          ) : (
            <div class="eval-compare" onClick={openSessionLink}>
              <Markdown text={shown.compare.markdown.replace(/\[([^\]]+)\]\(<#session\/\1>\)/g, "[Open conversation](<#session/$1>)")} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
