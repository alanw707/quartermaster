/**
 * The Inspector's views: a session's request list (a section of the session
 * view and the drawer's Inspector tab) and one request taken apart. Every
 * figure comes from the core (src/inspect.ts); this only lays it out, in the
 * tokens the provider reported wherever it reported them.
 */
import { SavingsLine, SavedCell, useSavings } from "../components/savings.tsx";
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
  base_instructions: "Base instructions",
  persona: "Persona",
  startup_memory: "Startup memory",
  recalled_memory: "Recalled memory",
  instruction_file: "Instruction files",
  skills_heading: "Skills heading",
  skills_catalogue: "Skills catalogue",
  invoked_skill: "Invoked skill (sent expansion)",
  mcp_definitions: "MCP tool definitions",
  mcp_call: "MCP calls",
  mcp_result: "MCP results",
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

function interruptionLabel(r: any): string {
  return r.interruption === "steered" ? "Interrupted by steering" : r.interruption === "cancelled" ? "Cancelled by user" : "Interrupted";
}

/** What a request's reply did, in a few words: the tools it called, or how it ended. */
function didWhat(r: any): { line: string; all: string[] } {
  const all: string[] = (r.calls ?? []).map(callText);
  if (r.interruption) return { line: interruptionLabel(r), all: [] };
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

/** A token cell for a figure the provider did not report: said so, never drawn as 0 or left blank. */
const NOT_REPORTED = (
  <td class="num unreported" title="The response carried no figure for this">
    not reported
  </td>
);

/**
 * One request's row: what its reply did, and its tokens as the provider reported them. The whole
 * row opens the request (critique inspector#4); what the model did is its link, for the keyboard.
 */
function RequestRow({ r, peak, limit, open }: { r: any; peak: number; limit: number | null; open: () => void }) {
  const did = didWhat(r);
  const t = r.tokens;
  // A response without a cached-token count leaves any cached reads inside the input figure.
  const cache = t && t.cacheReported !== false;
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
      {t ? (
        <td class="num" title={`${count(t.sent)} tokens sent`}>
          {tokens(t.sent)}
          {peak > 0 ? <Meter sent={t.sent} peak={peak} limit={limit} /> : null}
        </td>
      ) : (
        NOT_REPORTED
      )}
      {t ? (
        <td class="num" title={`${count(t.input)} tokens neither read from nor written to the cache${cache ? "" : "; any read from cache are in this figure, as the provider did not report them apart"}`}>
          {tokens(t.input)}
        </td>
      ) : (
        NOT_REPORTED
      )}
      {cache ? (
        <td
          class={`num${r.cacheMiss ? " warning" : ""}`}
          title={`${count(t.cached)} read from cache${t.sent > 0 ? `, ${Math.round((100 * t.cached) / t.sent)}% of the tokens sent` : ""}${r.cacheMiss ? "; less than the request before read: the cache broke here" : ""}`}
        >
          {`${r.cacheMiss ? "⚠ " : ""}${tokens(t.cached)}`}
        </td>
      ) : (
        NOT_REPORTED
      )}
      {cache ? (
        <td class="num" title={`${count(t.written)} written to the cache`}>
          {tokens(t.written)}
        </td>
      ) : (
        NOT_REPORTED
      )}
      {t ? (
        <td class="num" title={`${count(t.output)} tokens written by the model`}>
          {tokens(t.output)}
        </td>
      ) : (
        NOT_REPORTED
      )}
      <td class="num">{r.ms === null ? "" : took(r.ms)}</td>
    </tr>
  );
}

/** Requests to a page of the list: a long session is paged rather than drawn whole. */
export const REQUESTS_PER_PAGE = 50;

/** A request a reader looks for: one that failed or where the cache broke. */
const trouble = (r: any) => r.failed || r.cacheMiss;

/**
 * The pages of a long request list, each a link, those holding a failed
 * request or a cache miss marked ⚠ so they stay a click away. Nothing for one page.
 */
function Pager({ pages, page, total, go: turnTo }: { pages: any[][]; page: number; total: number; go: (page: number) => void }) {
  if (pages.length < 2) return null;
  const first = page * REQUESTS_PER_PAGE + 1;
  const last = first + pages[page]!.length - 1;
  return (
    <p class="pager" id="requests-pager">
      <span>{`Requests ${first}–${last} of ${total}`}</span>
      {pages.map((rows, i) =>
        i === page ? (
          <span class="current" aria-current="page">{`${rows.some(trouble) ? "⚠ " : ""}${i + 1}`}</span>
        ) : (
          <Link action={() => turnTo(i)}>{`${rows.some(trouble) ? "⚠ " : ""}${i + 1}`}</Link>
        ),
      )}
    </p>
  );
}

/**
 * The session's requests, every one of them, grouped under the turn they
 * belong to and paged `REQUESTS_PER_PAGE` at a time, the latest page first.
 * Only the page's last turn starts open, so a long session is a short list of
 * turns. Each request links to the inspector: its view, or `open(n)` where
 * given (the drawer). Below them, the session's tool results by cost.
 * Without `heading` (the drawer, whose Inspector tab names it) no "Requests" heading.
 * What each column counts is on its heading's hover, not in a paragraph before it (inspector#5).
 */
export function RequestsSection({ id, list, open, heading = true }: { id: string; list: RequestList; open?: (n: number) => void; heading?: boolean }) {
  const { requests, turns } = list;
  const [showTools, setShowTools] = useState(false);
  const pages: any[][] = [];
  for (let i = 0; i < requests.length; i += REQUESTS_PER_PAGE) pages.push(requests.slice(i, i + REQUESTS_PER_PAGE));
  const [page, setPage] = useState(Math.max(0, pages.length - 1));
  const shown = pages[Math.min(page, pages.length - 1)] ?? [];
  const limit = list.limit?.tokens ?? null;
  const peak = Math.max(0, ...requests.map((r) => r.tokens?.sent ?? 0));
  const numbers = [...new Set(shown.map((r) => r.turn as number))];
  const show = (n: number) => (open ? open(n) : go({ view: "inspector", id, n }));
  return (
    <>
      {heading && <h3>Requests</h3>}
      <p class="key muted">In tokens, as the provider reported them; a response that reported none says not reported. Pick a request to take it apart.</p>
      <Pager pages={pages} page={page} total={requests.length} go={setPage} />
      <div id="requests">
        {numbers.map((turn, i) => {
          // The turn's facts are over all its requests; a turn split across pages says how many are on this one.
          const all = requests.filter((r) => r.turn === turn);
          const rows = shown.filter((r) => r.turn === turn);
          const message = turns?.find((t) => t.turn === turn)?.message ?? null;
          const peak = Math.max(0, ...all.map((r) => r.tokens?.sent ?? 0));
          const out = all.reduce((sum, r) => sum + (r.tokens?.output ?? 0), 0);
          const here = rows.length < all.length ? ` (${rows.length} on this page)` : "";
          return (
            <details class="turn" open={i === numbers.length - 1} key={`${page}-${turn}`}>
              <summary>
                <span class="turn-number">{`Turn ${turn}`}</span>
                <span class="turn-message" title={message ?? undefined}>
                  {message ?? ""}
                </span>
                <span class="turn-facts">{`${all.some(trouble) ? "⚠ " : ""}${all.length} request${all.length === 1 ? "" : "s"}${here} · ${tokens(peak)} sent · ${tokens(out)} out`}</span>
              </summary>
              <table class="requests">
                <thead>
                  <tr>
                    <th class="num" title="The request's number in the session">#</th>
                    <th title="What the model's reply did: the tools it called, or how it ended">what the model did</th>
                    <th class="num" title={`The whole context sent; the bar compares it with the largest request of the session${limit ? `, its share of the ${tokens(limit)} limit on hover` : ""}`}>
                      sent
                    </th>
                    <th class="num" title="Input neither read from nor written to the cache">uncached</th>
                    <th class="num" title="Input read from the cache, as the provider reported it">cache read</th>
                    <th class="num" title="Input written to the cache, as the provider reported it">cache write</th>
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
      <details class="tool-report" onToggle={e => setShowTools(e.currentTarget.open)}>
        <summary>Tool results</summary>
        {showTools && <ToolResultsSection id={id} />}
      </details>
    </>
  );
}

/**
 * The session's tool results ranked by what resending them cost (Tool Result
 * Cost, GLOSSARY): each tool's results summed, the costliest first, and a
 * tool opened to list its calls. Token figures are counted locally, so marked ≈.
 */
function ToolResultsSection({ id }: { id: string }) {
  const costs = useLoad(() => api(`/api/sessions/${encodeURIComponent(id)}/tool-results`));
  const [opened, setOpened] = useState<string>();
  const [sort, setSort] = useState<"estimatedTokens" | "sent" | "characters" | "repeats">("estimatedTokens");
  if (!costs || costs.tools.length === 0) return null;
  const ranked = costs.tools.map((tool: any) => ({
    ...tool,
    repeats: tool.calls.filter((call: any) => call.repeatOf).length,
  })).sort((a: any, b: any) => b[sort] - a[sort]);
  const repeats = ranked.reduce((sum: number, t: any) => sum + t.repeats, 0);
  return (
    <section class="tool-costs">

      <p class="key muted">
        {`First sent counts characters. Times sent counts requests carrying each result, including masked copies. Token counts are local estimates. ≈ ${tokens(costs.estimatedTokens)} tokens in all.`}
      </p>
      <label class="key">Rank tools by{" "}
        <select value={sort} onChange={event => setSort(event.currentTarget.value as typeof sort)}>
          <option value="estimatedTokens">Estimated tokens</option>
          <option value="characters">First send size</option>
          <option value="sent">Times sent</option>
          <option value="repeats">Repeated reads and searches</option>
        </select>
      </label>
      {repeats > 0 && <p class="key muted">{count(repeats)} repeated {repeats === 1 ? "call returned" : "calls returned"} identical content with the same arguments. Each call ran again.</p>}
      <table id="tool-results">
        <thead>
          <tr>
            <th>tool</th>
            <th class="num">calls</th>
            <th class="num">first sent</th>
            <th class="num">times sent</th>
            <th class="num">≈ tokens</th>
          </tr>
        </thead>
        <tbody>
          {ranked.flatMap((t: any) => {
            const isOpen = opened === t.tool;
            const row = (
              <tr class={`tool${isOpen ? " current" : ""}`}>
                <td>
                  <Link action={() => setOpened(isOpen ? undefined : t.tool)}>{t.tool}</Link>
                </td>
                <td class="num">{count(t.calls.length)}</td>
                <td class="num" title={`${count(t.characters)} characters`}>{count(t.characters)}</td>
                <td class="num">{count(t.sent)}</td>
                <td class="num" title={`≈ ${count(t.estimatedTokens)} tokens, counted locally`}>{`≈ ${tokens(t.estimatedTokens)}`}</td>
              </tr>
            );
            if (!isOpen) return [row];
            return [
              row,
              ...t.calls.map((c: any) => (
                <tr class="call">
                  <td class="subject" title={c.subject || undefined}>
                    {c.subject || c.toolCallId}
                    {c.repeatOf && <small class="muted" title={`Matches call ${c.repeatOf}`}> · repeated</small>}
                  </td>
                  <td />
                  <td class="num" title={`${count(c.characters)} characters`}>{count(c.characters)}</td>
                  <td class="num" title={c.masked > 0 ? `${count(c.masked)} of them carried its one-line mask instead` : undefined}>
                    {c.masked > 0 ? `${count(c.sent)} (${count(c.masked)} masked)` : count(c.sent)}
                  </td>
                  <td class="num" title={`≈ ${count(c.estimatedTokens)} tokens, counted locally`}>{`≈ ${tokens(c.estimatedTokens)}`}</td>
                </tr>
              )),
            ];
          })}
        </tbody>
      </table>
    </section>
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
  return `Cache: ${count(cache.cachedReadTokens)} tokens read from cache; ${where}${partly}${broke}.${cache.cause ? ` ${cache.cause.text}` : ""}`;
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
  const savings = useSavings(id, r.index, r.verified && r.rebuildCheck?.ok !== false);
  const [visible, setVisible] = useState(100);
  const [part, setPart] = useState<number>();
  const [raw, setRaw] = useState<{ verification: string; text: string }>();
  const header = (
    <>
      {!embedded && (
        <p>
          <Link action={() => go({ view: "session", id })}>Back to conversation</Link>
        </p>
      )}
      <h2>
        {`Request ${r.index}`}
        <span class="muted">{` · turn ${r.turn}${r.interruption ? " · " + interruptionLabel(r) : r.failed ? " · failed" : ""}${r.retry ? " · a retry" : ""}`}</span>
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
      <SavingsLine data={savings} />
      <p id="cache" class={r.cache.shorterThanBefore || r.cache.cause ? "warning" : "facts"}>
        {cacheLine(r.cache, r.parts)}
      </p>
      <table id="parts">
        <caption><details><summary>How tokens are estimated</summary>{r.split.label}. {r.split.basis === "reported" && `Shares divide ${count(total)} reported tokens. Saved compares original and sent text independently of cache usage.`} {r.parts.some((p: any) => p.breakdown) && "Indented rows divide the parent estimate; they are not additional tokens."}</details></caption>
        <thead>
          <tr>
            <th class="num">#</th>
            <th>part</th>
            <th class="num">≈ saved</th>
            <th class="num">≈ sent</th>
            <th class="num">share</th>
            <th>cache</th>
          </tr>
        </thead>
        <tbody>
          {r.parts.slice(0, visible).flatMap((p: any) => {
            const row = (
              <tr class={part === p.position ? "current" : undefined}>
                <td class="num">{String(p.position)}</td>
                <td class="part-name">
                  <Link action={() => setPart(part === p.position ? undefined : p.position)}>
                    <PartName p={p} />
                    {p.category === "system_prompt" && !p.breakdown && " (unattributed)"}
                  </Link>
                  {p.change !== "same" && <span class="tag" title={p.change === "new" ? "No previous part at this position" : "Content differs from the previous request"}>{p.change}</span>}
                  {/* A message part an extension, a skill or memory put there is labelled with its source (ADR-0013). */}
                  {p.source && <span class="source">{` (${p.source})`}</span>}
                </td>
                <SavedCell data={savings} seqs={p.savingsSeqs} />
                <td class="num" title={count(p.localTokens) + " tokens locally"}>{count(p.estimatedTokens)}</td>
                <td class="num">{total > 0 ? percent(p.estimatedTokens / total) : "-"}</td>
                <td>{p.cached ? "cached" : p.partlyCached ? `partly, ≈ ${count(p.cachedTokens)}` : ""}</td>
              </tr>
            );
            const sections = p.breakdown?.map((section: any) => (
              <tr class="part-breakdown">
                <td />
                <td colSpan={2} class="part-name">
                  {section.category === "instruction_file" ? section.source.split(/[\\/]/).at(-1) : partLabel(section.category)}
                  {section.source && <span class="source" title={section.source}>{" \u00B7 " + section.source}</span>}
                </td>
                <td class="num">{count(section.estimatedTokens)}</td>
                <td class="num">{total > 0 ? percent(section.estimatedTokens / total) : "-"}</td>
                <td>{section.cached ? "cached" : section.partlyCached ? "partly, \u2248 " + count(section.cachedTokens) : ""}</td>
              </tr>
            )) ?? [];
            if (part !== p.position || !shown) return [row, ...sections];
            // The part in full, under its own row.
            return [
              row,
              <tr class="part-text">
                <td colSpan={6}>
                  <div id="part">
                    {shown.source && <p class="source">{`from ${shown.source}`}</p>}
                    {(shown.category === "system_prompt" || shown.category === "tool_definitions") && (
                      <p class="muted">{shown.change === "same" ? "Unchanged since the previous request" :
                        shown.change === "changed" ? "Changed since the previous request" : "First occurrence at this position"}
                        {` · ${count(shown.characters)} JSON characters · `}<code title={shown.hash}>{shown.hash.replace(/^sha256:/, "").slice(0, 12)}</code>
                      </p>
                    )}
                    {r.promptSources && (shown.category === "system_prompt" || shown.category === "tool_definitions") &&
                      <p class="muted">Files recorded at session start (not necessarily sent in this part).</p>}
                    <Sources category={shown.category} sources={r.promptSources} />
                    <PartText key={shown.position} id={id} n={r.index} position={shown.position} hash={shown.hash} />
                  </div>
                </td>
              </tr>,
              ...sections,
            ];
          })}
        </tbody>
      </table>
      {visible < r.parts.length && <button type="button" onClick={() => setVisible(visible + 100)}>Show next {Math.min(100, r.parts.length - visible)} parts · {r.parts.length - visible} remaining</button>}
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

function PartText({id, n, position, hash}: {id: string; n: number; position: number; hash: string}) {
  const part = useLoad(() => api(requestsPath(id, n) + "/parts/" + position));
  if (!part) return <p>Loading…</p>;
  if (part.hash !== hash) return <p>Request changed. Reopen the Inspector.</p>;
  return <>
    {part.typed !== undefined && <p class="typed meta">{`typed: ${part.typed}`}</p>}
    <pre>{part.text}</pre>
  </>;
}

export function InspectorScreen({ id, n, embedded = false }: { id: string; n: number; embedded?: boolean }) {
  const r = useLoad(() => api(requestsPath(id, n) + "/overview"));
  return r ? <InspectorView id={id} r={r} embedded={embedded} /> : null;
}
