/**
 * The suggestions view: advice drawn by fixed rules from the most recent
 * sessions, each with its figures and links to the sessions it came from.
 * Every figure and sentence comes from the core (`/api/suggestions`); the
 * view only lays them out and changes nothing.
 */
import { api } from "./api.ts";
import { el, link } from "./dom.ts";

/** Ratios and shares are shown as percentages; whole numbers with separators; text as it is. */
function figureText(name: string, value: unknown): string {
  if (typeof value !== "number") return value === null ? "?" : String(value);
  if (/share|ratio/.test(name)) return `${+(value * 100).toFixed(1)}%`;
  return value.toLocaleString("en-US");
}

function suggestionItem(s: any, openSession: (id: string) => void): HTMLElement {
  return el(
    "li",
    { class: "suggestion" },
    el("p", {}, el("strong", {}, s.rule.replaceAll("_", " ")), ": ", s.advice),
    el("dl", { class: "figures" }, ...s.figures.flatMap((f: any) => [el("dt", {}, f.label), el("dd", {}, figureText(f.name, f.value))])),
    ...(s.notice ? [el("p", { class: "notice", role: "note" }, s.notice)] : []),
    el("p", {}, "From ", ...s.sessionIds.flatMap((id: string, i: number) => [...(i > 0 ? [", "] : []), link(id, () => openSession(id))])),
  );
}

/** The view's elements. `openSession` opens a past session. */
export async function suggestionsView(openSession: (id: string) => void): Promise<Node[]> {
  const recent = el("input", { id: "suggestions-recent", type: "number", min: "1", step: "1" });
  const button = el("button", { type: "button" }, "Show");
  const result = el("div", { id: "suggestions" });
  const load = (query: string) =>
    api(`/api/suggestions${query}`)
      .then((body) => {
        recent.value = String(body.recent);
        result.replaceChildren(
          el("p", { class: "facts" }, `Over the ${body.sessions.length} most recent sessions (of up to ${body.recent}).`),
          ...body.skipped.map((s: any) => el("p", { class: "notice" }, `skipped ${s.id}: ${s.reason}`)),
          body.suggestions.length === 0
            ? el("p", { role: "status" }, body.message)
            : el("ul", { class: "suggestions" }, ...body.suggestions.map((s: any) => suggestionItem(s, openSession))),
        );
      })
      .catch((error: Error) => result.replaceChildren(el("p", { class: "error", role: "alert" }, error.message)));
  button.addEventListener("click", () => void load(`?recent=${encodeURIComponent(recent.value)}`));
  await load("");
  return [
    el("h2", {}, "Suggestions"),
    el("p", {}, "Advice from fixed rules over your session records. Nothing is changed by it."),
    el("p", {}, el("label", { for: "suggestions-recent" }, "Recent sessions"), " ", recent, " ", button),
    result,
  ];
}
