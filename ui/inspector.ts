/**
 * The Inspector's views: a session's request list (a section of the session
 * view) and one request taken apart. Every figure comes from the core
 * (src/inspect.ts); this only lays it out.
 */
import { api, apiText } from "./api.ts";
import { el, link, table } from "./dom.ts";

/** What the views need from the page: how to show a view, run one, and go back to the session. */
export type Nav = {
  show(...children: Node[]): void;
  run(view: () => Promise<void>): void;
  session(id: string): void;
};

const count = (n: number) => n.toLocaleString("en-US");
const path = (id: string, n?: number) => `/api/sessions/${encodeURIComponent(id)}/requests${n === undefined ? "" : `/${n}`}`;

/** The session's requests, each linking to the inspector. */
export async function requestsSection(id: string, nav: Nav): Promise<HTMLElement[]> {
  const { requests } = await api(path(id));
  const rows = requests.map((r: any) => [
    link(String(r.index), () => nav.run(() => showInspector(id, r.index, nav))),
    String(r.turn),
    r.byteLength === null ? "?" : count(r.byteLength),
    [r.failed ? "failed" : "", r.retry ? "retry" : ""].filter(Boolean).join(", "),
  ]);
  return [el("h3", {}, "Requests"), table(["request", "turn", "bytes", "notes"], rows, { id: "requests", numeric: [0, 1, 2] })];
}

function usageLine(response: any): string {
  if (!response) return "response: none (nothing answered this request)";
  const t = response.tokens;
  return (
    `response usage: ${count(t.input)} input, ${count(t.output)} output, ${count(t.cacheRead)} cached-read, ${count(t.cacheWrite)} cache-write` +
    (response.stopReason ? ` (stop: ${response.stopReason})` : "") +
    (response.errorMessage ? `; ${response.errorMessage}` : "")
  );
}

function cacheLine(cache: any, parts: any[]): string {
  if (!cache.reported) return `cached prefix: ${cache.label}`;
  const inside = cache.endsInside;
  const where =
    cache.parts === 0
      ? inside
        ? "no part cached whole"
        : "nothing read from cache"
      : `the cached prefix covers parts 0 to ${cache.endsAfter} (${parts[cache.endsAfter]?.category})`;
  const partly = inside
    ? `${cache.parts === 0 ? "; it" : " and"} ends inside part ${inside.position} (${parts[inside.position]?.category}), about ${count(inside.cachedTokens)} of its ${count(parts[inside.position]?.estimatedTokens ?? 0)} estimated tokens cached`
    : "";
  const broke = cache.shorterThanBefore ? `; fewer tokens read from cache than the request before's ${count(cache.cachedReadTokensBefore)}: the cache broke here` : "";
  return `cached prefix: ${count(cache.cachedReadTokens)} tokens read from cache; ${where}${partly}${broke}`;
}

/**
 * Where a part's text came from (ADR-0012): for the system prompt, its
 * prompt file, the APPEND_SYSTEM.md files and each instruction file; for the
 * tool definitions, each tool's description file. Nothing for other parts,
 * or for a session recorded before prompt files.
 */
function sourcesOf(category: string, sources: any): HTMLElement[] {
  if (!sources) return [];
  const toolFiles = Object.entries(sources.prompts as Record<string, string>).filter(([name]) => name.startsWith("tools/"));
  let items: string[];
  if (category === "system_prompt") {
    items = [
      `SYSTEM.md: ${sources.prompts["SYSTEM.md"] ?? "?"}`,
      ...sources.appendSystem.map((path: string) => `APPEND_SYSTEM.md: ${path}`),
      ...sources.instructionFiles.map((path: string) => `instructions: ${path}`),
    ];
  } else if (category === "tool_definitions") {
    items = toolFiles.map(([name, source]) => `${name}: ${source}`);
  } else {
    return [];
  }
  return [el("p", {}, "Sources:"), el("ul", { id: "sources" }, ...items.map((item) => el("li", {}, item)))];
}

/** One request taken apart. */
export async function showInspector(id: string, n: number, nav: Nav): Promise<void> {
  const r = await api(path(id, n));
  const header = [
    el("p", {}, link(`Session ${id}`, () => nav.session(id))),
    el("h2", {}, `Request ${r.index} of session ${id}`),
    el(
      "p",
      { class: "facts" },
      `turn ${r.turn}, ${r.byteLength === null ? "?" : count(r.byteLength)} bytes${r.failed ? ", failed" : ""}${r.retry ? ", a retry" : ""}`,
    ),
  ];
  if (!r.verified) {
    nav.show(
      ...header,
      el("p", { class: "error", role: "alert", id: "verification" }, `Verification failed: ${r.reason}. Nothing from this request is shown, because the record cannot be trusted to show what was sent.`),
      ...(r.expected ? [el("p", {}, `hash of the bytes sent: ${r.expected}`)] : []),
      ...(r.actual ? [el("p", {}, `hash of the rebuilt bytes: ${r.actual}`)] : []),
    );
    return;
  }

  const total = r.split.total;
  const part = el("div", { id: "part" });
  const raw = el("div", {});
  const rows = r.parts.map((p: any) => [
    String(p.position),
    link(p.category, () =>
      part.replaceChildren(el("h3", {}, `Part ${p.position}: ${p.category}`), ...sourcesOf(p.category, r.promptSources), el("pre", {}, p.text)),
    ),
    count(p.characters),
    count(p.estimatedTokens),
    total > 0 ? `${((p.estimatedTokens / total) * 100).toFixed(1)}%` : "-",
    p.change,
    p.cached ? "cached" : p.partlyCached ? `partly cached (about ${count(p.cachedTokens)})` : "",
  ]);
  const parts = table(["#", "part", "characters", "tokens (estimated)", "share", "change", "cache"], rows, { id: "parts", numeric: [0, 2, 3, 4] });
  parts.prepend(el("caption", {}, `${r.split.label}: ${count(total)} tokens`));

  const showRaw = link("raw bytes", () =>
    nav.run(async () => {
      const { text, headers } = await apiText(`${path(id, n)}/raw`);
      raw.replaceChildren(el("p", { id: "verification", role: "status" }, headers.get("x-qm-verification") ?? ""), el("pre", { id: "raw" }, text));
    }),
  );

  nav.show(
    ...header,
    el("p", { class: "facts" }, `${r.wire}; ${r.verification}`),
    el("p", { id: "usage" }, usageLine(r.response)),
    el("p", { id: "cache", class: r.cache.shorterThanBefore ? "warning" : "" }, cacheLine(r.cache, r.parts)),
    parts,
    part,
    el("p", {}, showRaw),
    raw,
  );
}
