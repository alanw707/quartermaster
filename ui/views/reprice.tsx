/**
 * The repricing view: a model picker over every provider's priced models, and
 * the session's recorded tokens at the picked model's prices, per turn and in
 * total, beside the session's own cost. Every figure and text comes from the
 * core (`/api/prices`, `/api/sessions/:id/reprice`).
 */
import { useRef, useState } from "preact/hooks";
import { api } from "../api.ts";
import { count, messageOf } from "../format.ts";
import { Notes, Table, useLoad } from "../components/common.tsx";
import { BackToSession } from "./session.tsx";

export function RepriceView({ id }: { id: string }) {
  const prices = useLoad(() => api("/api/prices"));
  const picker = useRef<HTMLSelectElement>(null);
  const [result, setResult] = useState<{ body: any } | { error: string }>();
  if (!prices) return null;
  const reprice = () => {
    const [provider, model] = JSON.parse(picker.current!.value) as [string, string];
    const query = new URLSearchParams({ provider, model });
    api(`/api/sessions/${encodeURIComponent(id)}/reprice?${query}`).then(
      (body) => setResult({ body }),
      (error) => setResult({ error: messageOf(error) }),
    );
  };
  return (
    <>
      <BackToSession id={id} />
      <h2>{`Reprice session ${id}`}</h2>
      <p>
        <label for="reprice-model">Model</label>{" "}
        <select id="reprice-model" ref={picker}>
          {prices.providers.map((p: any) => (
            <optgroup label={`${p.provider} (${p.unit}${p.notional ? ", notional" : ""})`}>
              {p.models.map((m: any) => (
                <option value={JSON.stringify([p.provider, m.model])}>{`${p.provider} / ${m.model}`}</option>
              ))}
            </optgroup>
          ))}
        </select>{" "}
        <button type="button" onClick={reprice}>
          Reprice
        </button>
      </p>
      <div id="repricing-result">
        {result &&
          ("error" in result ? (
            <p class="error" role="alert">
              {result.error}
            </p>
          ) : (
            <Repricing body={result.body} />
          ))}
      </div>
    </>
  );
}

function Repricing({ body }: { body: any }) {
  const s = body.session;
  const t = body.target;
  const rows = body.turns.map((turn: any) => [
    String(turn.turn),
    count(turn.tokens.input),
    count(turn.tokens.output),
    count(turn.tokens.cacheRead),
    count(turn.tokens.cacheWrite),
    count(turn.context) + (turn.overLimit ? " (over the limit)" : ""),
    turn.own.costText,
    turn.costText,
  ]);
  const total = body.total;
  rows.push(["total", count(total.tokens.input), count(total.tokens.output), count(total.tokens.cacheRead), count(total.tokens.cacheWrite), "", total.own.costText, total.costText]);
  return (
    <>
      <p class="notice" role="note">
        {body.notice}
      </p>
      <p class="facts">
        {`${s.provider ?? "?"} / ${s.model ?? "?"} repriced at ${t.provider} / ${t.model}` + (t.contextLimit ? `, context limit ${count(t.contextLimit)} tokens` : "")}
      </p>
      <Notes notes={body.notes} />
      <Table
        headings={["turn", "input", "output", "cached-read", "cache-write", "context", `cost on ${s.model ?? "?"}`, `cost on ${t.model}`]}
        rows={rows}
        id="repricing"
        numeric={[0, 1, 2, 3, 4, 5]}
      />
    </>
  );
}
