/**
 * The page served by `qm serve`. It only lays out what the API returns; every
 * figure comes from the core. The token arrives in the address's fragment
 * (`#token=...`), is kept in memory, removed from the address bar, and sent
 * as a bearer header on every API request.
 *
 * Views are functions that fill `#app`. To add one, write a `show...`
 * function that fetches with `api()` and builds elements with `el()`, and
 * link to it with `link()`.
 */
import { api, takeToken } from "./api.ts";
import { el, link, table } from "./dom.ts";
import { contextView } from "./context.ts";
import { requestsSection, type Nav } from "./inspector.ts";
import { showLive, showNewSession } from "./live.ts";
import { handoffSection } from "./handoff.ts";
import { repricingView } from "./reprice.ts";
import { suggestionsView } from "./suggestions.ts";

const app = document.getElementById("app")!;

/** What to do when the current view is replaced, such as closing its event stream. */
let leaving: (() => void)[] = [];

export function onLeave(action: () => void): void {
  leaving.push(action);
}

export function show(...children: Node[]): void {
  for (const action of leaving) action();
  leaving = [];
  app.replaceChildren(...children);
}

function showError(error: unknown): void {
  show(el("p", { class: "error", role: "alert" }, String((error as Error).message ?? error)));
}

/** `2026-12-08T14:30:52.123Z` as `2026-12-08 14:30` (UTC), as `qm sessions` prints it. */
const when = (iso: string | undefined) => (iso ? iso.replace("T", " ").slice(0, 16) : "?");
const count = (n: number) => n.toLocaleString("en-US");

/** A link to a session: its live view when this core is running it, else the past-session view. */
export function sessionLink(id: string, status?: string): HTMLAnchorElement {
  return link(id, () => run(() => (status === "running" ? showLive(id) : showSession(id))));
}

async function showSessions(): Promise<void> {
  const list = await api("/api/sessions");
  if (list.sessions.length === 0) {
    show(el("h2", {}, "Sessions"), el("p", {}, `No sessions yet in ${list.dir}.`));
    return;
  }
  const statusOf = new Map(list.sessions.map((s: any) => [s.id, s.status]));
  const rows = list.sessions.map((s: any) => [
    when(s.started),
    sessionLink(s.id, s.status),
    // A session named in started_from may have no record; then it is shown, not linked.
    s.from ? (statusOf.has(s.from) ? sessionLink(s.from, statusOf.get(s.from) as string) : s.from) : "-",
    s.provider ?? "?",
    s.model ?? "?",
    String(s.turns),
    s.costText,
    s.statusText,
    s.cwd ?? "?",
  ]);
  const totals = [...list.totals, ...list.unpriced].map((t: any) => el("li", {}, t.text));
  show(
    el("h2", {}, "Sessions"),
    table(["started (UTC)", "session", "from", "provider", "model", "turns", "cost", "status", "folder"], rows, { id: "sessions" }),
    el("ul", { class: "totals" }, ...totals),
  );
}

export function exchangeItem(item: any): HTMLElement {
  switch (item.kind) {
    case "user":
      // A message Quartermaster wrote (the Handoff drafting instruction) carries its own label.
      return el("div", { class: `item user${item.requestedBy ? " quartermaster" : ""}` }, el("div", { class: "who" }, item.label ?? "you"), el("pre", {}, item.text));
    case "reply":
      return el(
        "div",
        { class: "item reply" },
        el("div", { class: "who" }, `model${item.stopReason === "error" || item.stopReason === "aborted" ? ` (${item.stopReason})` : ""}`),
        el("pre", {}, item.text),
        ...(item.errorMessage ? [el("p", { class: "error" }, item.errorMessage)] : []),
      );
    case "tool_call":
      return el("div", { class: "item tool" }, el("div", { class: "who" }, `[${item.name}]`), el("pre", {}, JSON.stringify(item.arguments, null, 2)));
    case "permission":
      return el("div", { class: "item meta" }, `${item.name}: ${item.decision} (by ${item.by})`);
    case "tool_result":
      return el(
        "details",
        { class: `item result${item.isError ? " failed" : ""}` },
        el("summary", {}, `${item.name} result${item.isError ? " (error)" : ""}: ${count(item.text.length)} characters`),
        el("pre", {}, item.text),
      );
    case "interrupt":
      return el("div", { class: "item meta" }, `turn ${item.turn} interrupted during ${item.during ?? "?"}`);
    case "warning":
      return el("div", { class: "item warning" }, item.text);
    case "turn_usage": {
      const t = item.tokens;
      return el(
        "div",
        { class: "item meta" },
        `turn ${item.turn}: ${count(t.input)} input, ${count(t.output)} output, ${count(t.cacheRead)} cached-read, ${count(t.cacheWrite)} cache-write; ${item.costText}`,
      );
    }
    case "session_end":
      return el("div", { class: "item meta" }, `session ended (${item.reason})`);
    default:
      return el("div", { class: "item meta" }, JSON.stringify(item));
  }
}

async function showSession(id: string): Promise<void> {
  const [body, cost, chain, handoff, requests] = await Promise.all([
    api(`/api/sessions/${encodeURIComponent(id)}`),
    api(`/api/sessions/${encodeURIComponent(id)}/cost`),
    api(`/api/sessions/${encodeURIComponent(id)}/chain`),
    api(`/api/sessions/${encodeURIComponent(id)}/handoff`).then((read) => handoffSection(read.handoff)),
    requestsSection(id, nav),
  ]);
  const s = body.session;
  const tokenCells = (t: any) => [count(t.input), count(t.output), count(t.cacheRead), count(t.cacheWrite)];
  const costRows = cost.turns.map((turn: any) => [String(turn.turn), ...tokenCells(turn.tokens), turn.costText]);
  costRows.push(["total", ...tokenCells(cost.total.tokens), cost.total.costText]);
  show(
    el("p", {}, link("All sessions", () => run(showSessions))),
    el("h2", {}, `Session ${s.id}`),
    el("p", { class: "facts" }, `${s.provider ?? "?"}, ${s.model ?? "?"}, started ${when(s.started)} UTC in ${s.cwd ?? "?"}, ${s.status}`),
    ...(body.notice ? [el("p", { class: "notice", role: "status" }, body.notice)] : []),
    ...cost.notes.map((note: string) => el("p", { class: "notice" }, `note: ${note}`)),
    el("h3", {}, "Cost"),
    el("p", {}, link("Reprice", () => run(async () => show(...(await repricingView(s.id, link("Back to the session", () => run(() => showSession(s.id))))))))),
    table(["turn", "input", "output", "cached-read", "cache-write", "cost"], costRows, { id: "cost", numeric: [0, 1, 2, 3, 4] }),
    ...chainSection(chain),
    // Beside the chain: the session's Handoff, with a start when none has started from it.
    ...handoff,
    el("p", {}, link("Context usage", () => run(async () => show(...(await contextView(s.id, link("Back to the session", () => run(() => showSession(s.id))))))))),
    ...requests,
    el("h3", {}, "Exchange"),
    el("div", { id: "exchange" }, ...body.exchange.map(exchangeItem)),
  );
}

/**
 * The Session Chain a past session belongs to: links to the sessions before
 * and after it, and the chain's totals, one per provider and unit (never
 * added together). Nothing for a session in no chain.
 */
function chainSection(chain: any): Node[] {
  if (chain.sessions.length < 2 && chain.notices.length === 0) return [];
  const statusOf = (id: string) => chain.sessions.find((s: any) => s.session.id === id)?.session.status;
  const step = (label: string, id: string | null) =>
    id ? el("span", {}, `${label}: `, sessionLink(id, statusOf(id))) : el("span", {}, `${label}: none`);
  const totals = [...chain.totals, ...chain.unpriced].map((t: any) => el("li", {}, t.text));
  return [
    el("h3", {}, "Session Chain"),
    el(
      "p",
      { id: "chain-links" },
      step("previous", chain.previous),
      " · ",
      step("next", chain.next),
      ` (session ${chain.position} of ${chain.sessions.length})`,
    ),
    ...chain.notices.map((notice: string) => el("p", { class: "notice" }, `note: ${notice}`)),
    el("ul", { class: "totals", id: "chain-totals" }, ...totals),
  ];
}

/** Run a view, showing its error in the page instead of blanking it. */
export function run(view: () => Promise<void>): void {
  view().catch(showError);
}

/** What the views in other modules need to navigate. */
const nav: Nav = { show, run, session: (id) => run(() => showSession(id)) };

document.getElementById("home")!.addEventListener("click", (event) => {
  event.preventDefault();
  run(showSessions);
});
document.getElementById("new-session")!.addEventListener("click", (event) => {
  event.preventDefault();
  run(showNewSession);
});

document.getElementById("suggestions-link")!.addEventListener("click", (event) => {
  event.preventDefault();
  run(async () => show(...(await suggestionsView(nav.session))));
});

if (takeToken()) run(showSessions);
else showError(new Error("This page needs the address qm serve printed, with its token."));
