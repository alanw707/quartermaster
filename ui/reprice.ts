/**
 * The repricing view: a model picker over every provider's priced models, and
 * the session's recorded tokens at the picked model's prices, per turn and in
 * total, beside the session's own cost. Every figure and text comes from the
 * core (`/api/prices`, `/api/sessions/:id/reprice`).
 */
import { api } from "./api.ts";
import { el, table } from "./dom.ts";

const count = (n: number) => n.toLocaleString("en-US");

/** The view's elements, under `back` (a link back to the session). */
export async function repricingView(id: string, back: Node): Promise<Node[]> {
  const prices = await api("/api/prices");
  const picker = el("select", { id: "reprice-model" });
  for (const p of prices.providers) {
    const group = el("optgroup", { label: `${p.provider} (${p.unit}${p.notional ? ", notional" : ""})` });
    for (const m of p.models) {
      const option = el("option", { value: JSON.stringify([p.provider, m.model]) }, `${p.provider} / ${m.model}`);
      group.append(option);
    }
    picker.append(group);
  }
  const button = el("button", { type: "button" }, "Reprice");
  const result = el("div", { id: "repricing-result" });
  button.addEventListener("click", () => {
    const [provider, model] = JSON.parse(picker.value) as [string, string];
    const query = new URLSearchParams({ provider, model });
    api(`/api/sessions/${encodeURIComponent(id)}/reprice?${query}`)
      .then((body) => result.replaceChildren(...repricing(body)))
      .catch((error: Error) => result.replaceChildren(el("p", { class: "error", role: "alert" }, error.message)));
  });
  return [
    el("p", {}, back),
    el("h2", {}, `Reprice session ${id}`),
    el("p", {}, el("label", { for: "reprice-model" }, "Model"), " ", picker, " ", button),
    result,
  ];
}

function repricing(body: any): Node[] {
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
  return [
    el("p", { class: "notice", role: "note" }, body.notice),
    el(
      "p",
      { class: "facts" },
      `${s.provider ?? "?"} / ${s.model ?? "?"} repriced at ${t.provider} / ${t.model}` +
        (t.contextLimit ? `, context limit ${count(t.contextLimit)} tokens` : ""),
    ),
    ...body.notes.map((note: string) => el("p", { class: "notice" }, `note: ${note}`)),
    table(
      ["turn", "input", "output", "cached-read", "cache-write", "context", `cost on ${s.model ?? "?"}`, `cost on ${t.model}`],
      rows,
      { id: "repricing", numeric: [0, 1, 2, 3, 4, 5] },
    ),
  ];
}
