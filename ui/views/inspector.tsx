/**
 * The Inspector's views: a session's request list (a section of the session
 * view) and one request taken apart. Every figure comes from the core
 * (src/inspect.ts); this only lays it out.
 */
import { useState } from "preact/hooks";
import { api, apiText } from "../api.ts";
import { count } from "../format.ts";
import { fail, go } from "../state/route.ts";
import { Link, Table, useLoad } from "../components/common.tsx";

export const requestsPath = (id: string, n?: number) => `/api/sessions/${encodeURIComponent(id)}/requests${n === undefined ? "" : `/${n}`}`;

/**
 * The session's requests (`requests` as `GET .../requests` lists them), each
 * linking to the inspector: its view, or `open(n)` where given (the drawer).
 */
export function RequestsSection({ id, requests, open }: { id: string; requests: any[]; open?: (n: number) => void }) {
  const rows = requests.map((r: any) => [
    <Link action={() => (open ? open(r.index) : go({ view: "inspector", id, n: r.index }))}>{String(r.index)}</Link>,
    String(r.turn),
    r.byteLength === null ? "?" : count(r.byteLength),
    [r.failed ? "failed" : "", r.retry ? "retry" : ""].filter(Boolean).join(", "),
  ]);
  return (
    <>
      <h3>Requests</h3>
      <Table headings={["request", "turn", "bytes", "notes"]} rows={rows} id="requests" numeric={[0, 1, 2]} />
    </>
  );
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
 * Where a part's text came from (ADR-0012), from the request's
 * `promptSources`: for the system prompt, its prompt file, the
 * APPEND_SYSTEM.md files and each instruction file; for the tool
 * definitions, each tool's description file. Nothing for other parts, or for
 * a session recorded before prompt files.
 */
function Sources({ category, sources }: { category: string; sources: any }) {
  if (!sources) return null;
  const prompts = sources.prompts as Record<string, string>;
  let items: string[];
  if (category === "system_prompt") {
    items = [
      `SYSTEM.md: ${prompts["SYSTEM.md"] ?? "?"}`,
      ...sources.appendSystem.map((path: string) => `APPEND_SYSTEM.md: ${path}`),
      ...sources.instructionFiles.map((path: string) => `instructions: ${path}`),
    ];
  } else if (category === "tool_definitions") {
    items = Object.entries(prompts)
      .filter(([name]) => name.startsWith("tools/"))
      .map(([name, source]) => `${name}: ${source}`);
  } else {
    return null;
  }
  return (
    <>
      <p>Sources:</p>
      <ul id="sources">
        {items.map((item) => (
          <li>{item}</li>
        ))}
      </ul>
    </>
  );
}

/** One request taken apart (`r` as `GET .../requests/:n` gives it). */
export function InspectorView({ id, r }: { id: string; r: any }) {
  const [part, setPart] = useState<any>();
  const [raw, setRaw] = useState<{ verification: string; text: string }>();
  const header = (
    <>
      <p>
        <Link action={() => go({ view: "session", id })}>{`Session ${id}`}</Link>
      </p>
      <h2>{`Request ${r.index} of session ${id}`}</h2>
      <p class="facts">{`turn ${r.turn}, ${r.byteLength === null ? "?" : count(r.byteLength)} bytes${r.failed ? ", failed" : ""}${r.retry ? ", a retry" : ""}`}</p>
    </>
  );
  if (!r.verified)
    return (
      <>
        {header}
        <p class="error" role="alert" id="verification">
          {`Verification failed: ${r.reason}. Nothing from this request is shown, because the record cannot be trusted to show what was sent.`}
        </p>
        {r.expected && <p>{`hash of the bytes sent: ${r.expected}`}</p>}
        {r.actual && <p>{`hash of the rebuilt bytes: ${r.actual}`}</p>}
      </>
    );

  const total = r.split.total;
  const rows = r.parts.map((p: any) => [
    String(p.position),
    // A message part an extension, a skill or memory put there is labelled with its source (ADR-0013).
    p.source ? (
      <>
        <Link action={() => setPart(p)}>{p.category}</Link>
        <span class="source">{` (${p.source})`}</span>
      </>
    ) : (
      <Link action={() => setPart(p)}>{p.category}</Link>
    ),
    count(p.characters),
    count(p.estimatedTokens),
    total > 0 ? `${((p.estimatedTokens / total) * 100).toFixed(1)}%` : "-",
    p.change,
    p.cached ? "cached" : p.partlyCached ? `partly cached (about ${count(p.cachedTokens)})` : "",
  ]);
  const showRaw = () =>
    apiText(`${requestsPath(id, r.index)}/raw`).then(
      ({ text, headers }) => setRaw({ verification: headers.get("x-qm-verification") ?? "", text }),
      fail,
    );

  return (
    <>
      {header}
      <p class="facts">{`${r.wire}; ${r.verification}`}</p>
      {r.rebuildCheck && (
        <p id="rebuild-check" class={r.rebuildCheck.ok ? "facts" : "error"} role={r.rebuildCheck.ok ? undefined : "alert"}>
          {r.rebuildCheck.statement}
        </p>
      )}
      <p id="usage">{usageLine(r.response)}</p>
      <p id="cache" class={r.cache.shorterThanBefore ? "warning" : ""}>
        {cacheLine(r.cache, r.parts)}
      </p>
      <Table
        headings={["#", "part", "characters", "tokens (estimated)", "share", "change", "cache"]}
        rows={rows}
        id="parts"
        numeric={[0, 2, 3, 4]}
        caption={`${r.split.label}: ${count(total)} tokens`}
      />
      <div id="part">
        {part && (
          <>
            <h3>{`Part ${part.position}: ${part.category}`}</h3>
            {part.source && <p class="source">{`from ${part.source}`}</p>}
            {/* Typed against sent (ticket 11): the part holds what was sent. */}
            {part.typed !== undefined && <p class="typed meta">{`typed: ${part.typed}`}</p>}
            <Sources category={part.category} sources={r.promptSources} />
            <pre>{part.text}</pre>
          </>
        )}
      </div>
      <p>
        <Link action={showRaw}>raw bytes</Link>
      </p>
      <div>
        {raw && (
          <>
            <p id="verification" role="status">
              {raw.verification}
            </p>
            <pre id="raw">{raw.text}</pre>
          </>
        )}
      </div>
    </>
  );
}

/** The inspector's view of request `n`, once it has loaded. */
export function InspectorScreen({ id, n }: { id: string; n: number }) {
  const r = useLoad(() => api(requestsPath(id, n)));
  return r ? <InspectorView id={id} r={r} /> : null;
}
