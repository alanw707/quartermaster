/**
 * The Context Usage Report view: per turn, the context of its last
 * successful request by category against the model's limit, as a table and
 * a stacked bar; then the largest parts of the session's last request. Every
 * figure comes from the core (src/context-report.ts); this only lays it out.
 */
import { api } from "./api.ts";
import { el, table } from "./dom.ts";

const count = (n: number) => n.toLocaleString("en-US");
const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

const CATEGORIES: [key: string, label: string][] = [
  ["system_prompt", "system prompt"],
  ["tool_definitions", "tool definitions"],
  ["user_message", "user messages"],
  ["model_reply", "model replies"],
  ["tool_result", "tool results"],
];
const labelOf = (key: string) => CATEGORIES.find(([k]) => k === key)?.[1] ?? key;

/** The view's elements, under `back` (a link back to the session). */
export async function contextView(id: string, back: Node): Promise<Node[]> {
  const report = await api(`/api/sessions/${encodeURIComponent(id)}/context`);
  const limit: number | null = report.limit.tokens;
  const limitText = limit === null ? "no context limit known" : `context limit ${count(limit)} tokens (from the ${report.limit.source === "session_start" ? "provider, at session start" : "price table"})`;

  const rows = report.turns.map((t: any) =>
    t.request === null
      ? [String(t.turn), "", ...CATEGORIES.map(() => ""), t.reason, "", ""]
      : [
          String(t.turn),
          String(t.request),
          ...CATEGORIES.map(([key]) => count(t.categories[key])),
          count(t.total) + (t.countedLocally ? " (counted locally)" : ""),
          t.share === null ? "?" : percent(t.share),
          bar(t, limit ?? Math.max(...report.turns.map((x: any) => x.total ?? 0))),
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

  return [
    el("p", {}, back),
    el("h2", {}, `Context usage of session ${id}`),
    el("p", { class: "notice", role: "note" }, `All token figures are an ${report.label}.`),
    ...(report.notice ? [el("p", { class: "notice", role: "status" }, report.notice)] : []),
    el("p", { class: "facts" }, limitText),
    el("h3", {}, "By turn (each turn's last successful request)"),
    legend(),
    table(
      ["turn", "request", ...CATEGORIES.map(([, label]) => label), "total (estimated)", "of limit", ""],
      rows,
      { id: "context-turns", numeric: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
    ),
    el("h3", {}, report.lastRequest === null ? "Largest parts" : `Largest parts of request ${report.lastRequest}`),
    report.largestParts.length === 0
      ? el("p", {}, "No successful request.")
      : table(["turn", "category", "tokens (estimated)", "cache", "characters", "excerpt"], parts, { id: "largest-parts", numeric: [0, 2, 4] }),
  ];
}

/** A stacked bar of the turn's categories, its full width being `scale` tokens. */
function bar(turn: any, scale: number): HTMLElement {
  const segments = CATEGORIES.map(([key, label]) => {
    const tokens: number = turn.categories[key];
    const width = scale > 0 ? (100 * tokens) / scale : 0;
    return el("span", { class: `seg ${key}`, style: `width:${width}%`, title: `${label}: ${count(tokens)} (estimated)` });
  });
  return el("div", { class: "context-bar" }, ...segments);
}

function legend(): HTMLElement {
  return el("p", { class: "legend" }, ...CATEGORIES.flatMap(([key, label]) => [el("span", { class: `swatch ${key}` }), ` ${label} `]));
}
