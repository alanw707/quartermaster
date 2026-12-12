/**
 * The Inspector's views: a session's request list (a section of the session
 * view and the drawer's Inspector tab) and one request taken apart. Every
 * figure comes from the core (src/inspect.ts); this only lays it out, in the
 * tokens the provider reported wherever it reported them.
 */
import { useState } from "preact/hooks";
import { api, apiText } from "../api.ts";
import { approxTokens, count, percent, tokens, took } from "../format.ts";
import { fail, go } from "../state/route.ts";
import { Link, useLoad } from "../components/common.tsx";
import { callLine } from "../components/tool-card.tsx";
import { fillPercent } from "../state/bars.ts";

export const requestsPath = (id: string, n?: number) => `/api/sessions/${encodeURIComponent(id)}/requests${n === undefined ? "" : `/${n}`}`;

/** What `GET .../requests` gives: the requests, each turn's opening message, and the context limit. */
export type RequestList = { requests: any[]; turns: { turn: number; message: string | null }[]; limit: { tokens: number | null } };

const PART_LABELS: Record<string, string> = {
  system_prompt: "system prompt",
  tool_definitions: "tool definitions",
  user_message: "user message",
  model_reply: "model reply",
  tool_result: "tool result",
};
export const partLabel = (category: string) => PART_LABELS[category] ?? category;

/** A call as the record has it, in a few words; a call through the lookup named by the tool it used. */
function callText(call: { name: string; arguments: any }): string {
  const viaLookup = call.name === "use_tool" && typeof call.arguments?.name === "string";
  return viaLookup ? callLine(call.arguments.name, call.arguments.arguments) : callLine(call.name, call.arguments);
}

/** What a request's reply did, in a few words: the tools it called, or how it ended. */
function didWhat(r: any): { line: string; all: string[] } {
  const all: string[] = (r.calls ?? []).map(callText);
  if (all.length > 0) return { line: all.length === 1 ? all[0]! : `${all[0]} +${all.length - 1} more`, all };
  if (r.failed) return { line: "Failed", all };
  const ended: Record<string, string> = { stop: "Answered", length: "Hit the output limit", aborted: "Stopped", error: "Ended in an error" };
  return { line: r.stop === null ? "No reply" : (ended[r.stop] ?? r.stop), all };
}

/**
 * A thin bar of what a request sent against the largest request of the session, so the
 * requests can be told apart (critique inspector#3); never thinner than a visible tick. Its
 * share of the context limit is on hover, and warms it past four fifths.
 */
function Meter({ sent, peak, limit }: { sent: number; peak: number; limit: number | null }) {
  const share = limit ? sent / limit : null;
  return (
    <span class={`meter${share !== null && share > 0.8 ? " full" : ""}`} title={share === null ? `${count(sent)} tokens sent` : `${percent(share)} of the ${tokens(limit!)} context limit`}>
      <span style={`width:${fillPercent(sent, peak, 6)}%`} />
    </span>
  );
}

/** One request's row: what its reply did, and its reported tokens. */
/**
 * One request's row: what its reply did, and its reported tokens. The whole row opens the
 * request (critique inspector#4); what the model did is its link, for the keyboard.
 */
function RequestRow({ r, peak, limit, open }: { r: any; peak: number; limit: number | null; open: () => void }) {
  const did = didWhat(r);
  const t = r.tokens;
  return (
    <tr
      class={`opens${r.failed ? " failed" : ""}`}
      onClick={(event) => {
        // The link opens it itself; a click elsewhere in the row does the same.
        if (!(event.target as Element).closest("a")) open();
      }}
    >
      <td class="num">{String(r.index)}</td>
      <td class="did" title={did.all.join("\n") || undefined}>
        <Link action={open}>{did.line}</Link>
        {r.retry && <span class="tag">retry</span>}
      </td>
      <td class="num" title={t ? `${count(t.sent)} tokens sent` : undefined}>
        {t ? tokens(t.sent) : ""}
        {t && peak > 0 ? <Meter sent={t.sent} peak={peak} limit={limit} /> : null}
      </td>
      <td class={`num${r.cacheMiss ? " warning" : ""}`} title={t ? `${count(t.cached)} read from cache${r.cacheMiss ? "; less than the request before read: the cache broke here" : ""}` : undefined}>
        {t && t.sent > 0 ? `${r.cacheMiss ? "⚠ " : ""}${Math.round((100 * t.cached) / t.sent)}%` : ""}
      </td>
      <td class="num" title={t ? `${count(t.output)} tokens written by the model` : undefined}>
        {t ? tokens(t.output) : ""}
      </td>
      <td class="num">{r.ms === null ? "" : took(r.ms)}</td>
    </tr>
  );
}

/**
 * The session's requests, grouped under the turn they belong to. Only the
 * latest turn starts open, so a long session is a short list of turns.
 * Each request links to the inspector: its view, or `open(n)` where given (the drawer).
 * Without `heading` (the drawer, whose Inspector tab names it) no "Requests" heading.
 * What each column counts is on its heading's hover, not in a paragraph before it (inspector#5).
 */
export function RequestsSection({ id, list, open, heading = true }: { id: string; list: RequestList; open?: (n: number) => void; heading?: boolean }) {
  const { requests, turns } = list;
  const limit = list.limit?.tokens ?? null;
  const peak = Math.max(0, ...requests.map((r) => r.tokens?.sent ?? 0));
  const numbers = [...new Set(requests.map((r) => r.turn as number))];
  const show = (n: number) => (open ? open(n) : go({ view: "inspector", id, n }));
  return (
    <>
      {heading && <h3>Requests</h3>}
      <p class="key muted">In tokens, as the provider reported them. Pick a request to take it apart.</p>
      <div id="requests">
        {numbers.map((turn, i) => {
          const rows = requests.filter((r) => r.turn === turn);
          const message = turns?.find((t) => t.turn === turn)?.message ?? null;
          const peak = Math.max(0, ...rows.map((r) => r.tokens?.sent ?? 0));
          const out = rows.reduce((sum, r) => sum + (r.tokens?.output ?? 0), 0);
          const trouble = rows.some((r) => r.failed || r.cacheMiss);
          return (
            <details class="turn" open={i === numbers.length - 1}>
              <summary>
                <span class="turn-number">{`Turn ${turn}`}</span>
                <span class="turn-message" title={message ?? undefined}>
                  {message ?? ""}
                </span>
                <span class="turn-facts">{`${trouble ? "⚠ " : ""}${rows.length} request${rows.length === 1 ? "" : "s"} · ${tokens(peak)} sent · ${tokens(out)} out`}</span>
              </summary>
              <table class="requests">
                <thead>
                  <tr>
                    <th class="num" title="The request's number in the session">#</th>
                    <th title="What the model's reply did: the tools it called, or how it ended">what the model did</th>
                    <th class="num" title={`The whole context sent; the bar compares it with the largest request of the session${limit ? `, its share of the ${tokens(limit)} limit on hover` : ""}`}>
                      sent
                    </th>
                    <th class="num" title="The share of what was sent that was read from cache">cached</th>
                    <th class="num" title="What the model wrote">out</th>
                    <th class="num" title="How long the request took">took</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <RequestRow r={r} peak={peak} limit={limit} open={() => show(r.index)} />
                  ))}
                </tbody>
              </table>
            </details>
          );
        })}
      </div>
    </>
  );
}

function cacheLine(cache: any, parts: any[]): string {
  if (!cache.reported) return `Cache: ${cache.label}.`;
  const inside = cache.endsInside;
  const label = (position: number) => `part ${position} (${partLabel(parts[position]?.category ?? "?")})`;
  const where =
    cache.parts === 0 ? (inside ? "no part cached whole" : "nothing read from cache") : `it covers parts 0 to ${cache.endsAfter}, the last a ${partLabel(parts[cache.endsAfter]?.category ?? "?")}`;
  const partly = inside
    ? `${cache.parts === 0 ? "; it" : " and"} ends inside ${label(inside.position)}, about ${count(inside.cachedTokens)} of its ${count(parts[inside.position]?.estimatedTokens ?? 0)} estimated tokens cached`
    : "";
  const broke = cache.shorterThanBefore ? `. Fewer than the request before's ${count(cache.cachedReadTokensBefore)}: the cache broke here` : "";
  return `Cache: ${count(cache.cachedReadTokens)} tokens read from cache; ${where}${partly}${broke}.`;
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
    <ul id="sources">
      {items.map((item) => (
        <li>{item}</li>
      ))}
    </ul>
  );
}

/** A part's name: its kind, and for a reply or a result the call it made or answers. */
function PartName({ p }: { p: any }) {
  const calls: string[] = (p.calls ?? []).map(callText);
  const about = calls.length === 0 ? "" : p.category === "model_reply" ? ` → ${calls.join(", ")}` : ` · ${calls.join(", ")}`;
  return (
    <>
      {partLabel(p.category)}
      {about && <span class="about">{about}</span>}
    </>
  );
}

/** The reply's figures, each with its label. */
function Figures({ r }: { r: any }) {
  const t = r.tokens;
  const usage = r.response?.tokens;
  const asked = didWhat(r);
  return (
    <dl id="usage" class="figures">
      {t && usage ? (
        <>
          <dt>sent</dt>
          <dd>{`${count(t.sent)} tokens: ${count(t.cached)} from cache, ${count(usage.input + usage.cacheWrite)} new${t.written > 0 ? ` (${count(t.written)} written to cache)` : ""}`}</dd>
          <dt>out</dt>
          <dd>{`${count(t.output)} tokens`}</dd>
        </>
      ) : (
        <>
          <dt>reply</dt>
          <dd>{r.response ? "no usage reported" : "none: nothing answered this request"}</dd>
        </>
      )}
      <dt>{asked.all.length > 0 ? "asked for" : "then"}</dt>
      <dd>{asked.all.length > 0 ? asked.all.join("; ") : asked.line}</dd>
      {r.response?.errorMessage && (
        <>
          <dt>error</dt>
          <dd>{r.response.errorMessage}</dd>
        </>
      )}
      {r.ms !== null && r.ms !== undefined && (
        <>
          <dt>took</dt>
          <dd>{took(r.ms)}</dd>
        </>
      )}
    </dl>
  );
}

/** One request taken apart (`r` as `GET .../requests/:n` gives it); `embedded` (in the drawer) leaves out the way back to the session. */
export function InspectorView({ id, r, embedded = false }: { id: string; r: any; embedded?: boolean }) {
  const [part, setPart] = useState<number>();
  const [raw, setRaw] = useState<{ verification: string; text: string }>();
  const header = (
    <>
      {!embedded && (
        <p>
          <Link action={() => go({ view: "session", id })}>{`Session ${id}`}</Link>
        </p>
      )}
      <h2>
        {`Request ${r.index}`}
        <span class="muted">{` · turn ${r.turn}${r.failed ? " · failed" : ""}${r.retry ? " · a retry" : ""}`}</span>
      </h2>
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
  const rebuilt = !r.rebuildCheck || r.rebuildCheck.ok;
  const showRaw = () =>
    apiText(`${requestsPath(id, r.index)}/raw`).then(
      ({ text, headers }) => setRaw({ verification: headers.get("x-qm-verification") ?? "", text }),
      fail,
    );
  const shown = part === undefined ? undefined : r.parts[part];

  return (
    <>
      {header}
      {/* The proof stays one line until asked for; a rebuild check that failed is said outright. */}
      <details class="checks">
        <summary>{rebuilt ? "✓ Verified: rebuilt from the record, byte for byte" : "✓ Verified, byte for byte"}</summary>
        <p class="facts">{`${r.wire}; ${r.verification}`}</p>
        {r.rebuildCheck && rebuilt && (
          <p id="rebuild-check" class="facts">
            {r.rebuildCheck.statement}
          </p>
        )}
      </details>
      {r.rebuildCheck && !rebuilt && (
        <p id="rebuild-check" class="error" role="alert">
          {r.rebuildCheck.statement}
        </p>
      )}
      <Figures r={r} />
      <p id="cache" class={r.cache.shorterThanBefore ? "warning" : "facts"}>
        {cacheLine(r.cache, r.parts)}
      </p>
      <table id="parts">
        <caption>{`Its parts, in tokens estimated: the reported ${count(total)} shared out over them by length.`}</caption>
        <thead>
          <tr>
            <th class="num">#</th>
            <th>part</th>
            <th class="num">≈ tokens</th>
            <th class="num">share</th>
            <th>cache</th>
          </tr>
        </thead>
        <tbody>
          {r.parts.flatMap((p: any) => {
            const row = (
              <tr class={part === p.position ? "current" : undefined}>
                <td class="num">{String(p.position)}</td>
                <td class="part-name">
                  <Link action={() => setPart(part === p.position ? undefined : p.position)}>
                    <PartName p={p} />
                  </Link>
                  {p.change !== "same" && <span class="tag">{p.change}</span>}
                  {/* A message part an extension, a skill or memory put there is labelled with its source (ADR-0013). */}
                  {p.source && <span class="source">{` (${p.source})`}</span>}
                </td>
                <td class="num">{count(p.estimatedTokens)}</td>
                <td class="num">{total > 0 ? percent(p.estimatedTokens / total) : "-"}</td>
                <td>{p.cached ? "cached" : p.partlyCached ? `partly, ≈ ${count(p.cachedTokens)}` : ""}</td>
              </tr>
            );
            if (part !== p.position || !shown) return [row];
            // The part in full, under its own row.
            return [
              row,
              <tr class="part-text">
                <td colSpan={5}>
                  <div id="part">
                    {shown.source && <p class="source">{`from ${shown.source}`}</p>}
                    {/* Typed against sent (ticket 11): the part holds what was sent. */}
                    {shown.typed !== undefined && <p class="typed meta">{`typed: ${shown.typed}`}</p>}
                    <Sources category={shown.category} sources={r.promptSources} />
                    <pre>{shown.text}</pre>
                  </div>
                </td>
              </tr>,
            ];
          })}
        </tbody>
      </table>
      <p>
        <Link action={showRaw}>raw bytes</Link>
        {r.byteLength !== null && <span class="muted">{` · ${approxTokens(r.byteLength)}, as sent`}</span>}
      </p>
      {raw && (
        <>
          <p id="verification" role="status" class="facts">
            {raw.verification}
          </p>
          <pre id="raw">{raw.text}</pre>
        </>
      )}
    </>
  );
}

/** The inspector's view of request `n`, once it has loaded. */
export function InspectorScreen({ id, n, embedded = false }: { id: string; n: number; embedded?: boolean }) {
  const r = useLoad(() => api(requestsPath(id, n)));
  return r ? <InspectorView id={id} r={r} embedded={embedded} /> : null;
}
