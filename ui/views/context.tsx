/**
 * The Context Usage Report view: per turn, the context of its last
 * successful request by category against the model's limit, as a table and
 * a stacked bar; then the largest parts of the session's last request. Every
 * figure comes from the core (src/context-report.ts); this only lays it out.
 */
import { api } from "../api.ts";
import { count, percent } from "../format.ts";
import { Table, useLoad } from "../components/common.tsx";
import { BackToSession } from "./session.tsx";

const CATEGORIES: [key: string, label: string][] = [
  ["system_prompt", "system prompt"],
  ["tool_definitions", "tool definitions"],
  ["user_message", "user messages"],
  ["model_reply", "model replies"],
  ["tool_result", "tool results"],
];
const labelOf = (key: string) => CATEGORIES.find(([k]) => k === key)?.[1] ?? key;

/** The report of session `id`; `embedded` (in the drawer) leaves out the way back to the session. */
export function ContextView({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const report = useLoad(() => api(`/api/sessions/${encodeURIComponent(id)}/context`));
  if (!report) return null;
  const limit: number | null = report.limit.tokens;
  const limitText =
    limit === null
      ? "no context limit known"
      : `context limit ${count(limit)} tokens (from the ${report.limit.source === "session_start" ? "provider, at session start" : report.limit.source === "model_changed" ? "model switch" : "price table"})`;

  const rows = report.turns.map((t: any) =>
    t.request === null
      ? [String(t.turn), "", ...CATEGORIES.map(() => ""), t.reason, "", ""]
      : [
          String(t.turn),
          String(t.request),
          ...CATEGORIES.map(([key]) => count(t.categories[key])),
          count(t.total) + (t.countedLocally ? " (counted locally)" : ""),
          t.share === null ? "?" : percent(t.share),
          <Bar turn={t} scale={limit ?? Math.max(...report.turns.map((x: any) => x.total ?? 0))} />,
        ],
  );
  const parts = report.largestParts.map((p: any) => [
    String(p.turn),
    labelOf(p.category),
    count(p.estimatedTokens),
    p.cached ? "cached" : p.partlyCached ? `partly cached (about ${count(p.cachedTokens)})` : "",
    count(p.characters),
    p.excerpt,
  ]);

  return (
    <>
      {!embedded && <BackToSession id={id} />}
      <h2>{`Context usage of session ${id}`}</h2>
      <p class="notice" role="note">{`All token figures are an ${report.label}.`}</p>
      {report.notice && (
        <p class="notice" role="status">
          {report.notice}
        </p>
      )}
      <p class="facts">{limitText}</p>
      <h3>By turn (each turn's last successful request)</h3>
      <Legend />
      <Table
        headings={["turn", "request", ...CATEGORIES.map(([, label]) => label), "total (estimated)", "of limit", ""]}
        rows={rows}
        id="context-turns"
        numeric={[0, 1, 2, 3, 4, 5, 6, 7, 8]}
      />
      <h3>{report.lastRequest === null ? "Largest parts" : `Largest parts of request ${report.lastRequest}`}</h3>
      {report.largestParts.length === 0 ? (
        <p>No successful request.</p>
      ) : (
        <Table headings={["turn", "category", "tokens (estimated)", "cache", "characters", "excerpt"]} rows={parts} id="largest-parts" numeric={[0, 2, 4]} />
      )}
    </>
  );
}

/** A stacked bar of the turn's categories, its full width being `scale` tokens. */
function Bar({ turn, scale }: { turn: any; scale: number }) {
  return (
    <div class="context-bar">
      {CATEGORIES.map(([key, label]) => {
        const tokens: number = turn.categories[key];
        const width = scale > 0 ? (100 * tokens) / scale : 0;
        return <span class={`seg ${key}`} style={`width:${width}%`} title={`${label}: ${count(tokens)} (estimated)`} />;
      })}
    </div>
  );
}

function Legend() {
  return (
    <p class="legend">
      {CATEGORIES.map(([key, label]) => (
        <>
          <span class={`swatch ${key}`} />
          {` ${label} `}
        </>
      ))}
    </p>
  );
}
