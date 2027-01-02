import { useEffect, useState } from "preact/hooks";
import { showTurn } from "../state/drawer.ts";
import { OutputDetails } from "../components/output-details.tsx";
import { SessionSavings } from "../components/savings.tsx";
import { Coverage } from "../components/coverage.tsx";
/**
 * A session's usage, turn by turn: what each turn's context came to against
 * the model's limit (the Context Usage Report, src/context-report.ts), what
 * its requests sent new, read from cache and got back, and what it cost (the
 * cost report, `qm cost`). Then the largest parts of the last request, folded.
 * Every figure comes from the core; this only lays it out.
 */
import { api, loadContext } from "../api.ts";
import { count, money, percent, tokens } from "../format.ts";
import { Notes, useLoad } from "../components/common.tsx";
import { shownSegments } from "../state/bars.ts";
import { partLabel, requestsPath } from "../state/requests.ts";
import { BackToSession } from "./session.tsx";
import { hasTree, TreeTotal } from "../components/tree-total.tsx";
import { totalWords } from "../state/working-line.ts";

const CATEGORIES: [key: string, label: string][] = [
  ["persona", partLabel("persona")],
  ["base_instructions", partLabel("base_instructions")],
  ["instruction_file", partLabel("instruction_file")],
  ["skills_heading", partLabel("skills_heading")],
  ["skills_catalogue", partLabel("skills_catalogue")],
  ["always_on_heading", partLabel("always_on_heading")],
  ["always_on_skill", partLabel("always_on_skill")],
  ["startup_memory", partLabel("startup_memory")],
  ["system_prompt", "System prompt (unattributed)"],
  ["tool_definitions", partLabel("tool_definitions")],
  ["mcp_definitions", partLabel("mcp_definitions")],
  ["user_message", "User messages"],
  ["recalled_memory", partLabel("recalled_memory")],
  ["invoked_skill", partLabel("invoked_skill")],
  ["model_reply", "Model replies"],
  ["mcp_call", partLabel("mcp_call")],
  ["tool_result", "Tool results"],
  ["mcp_result", partLabel("mcp_result")],
];

const LIMIT_SOURCES: Record<string, string> = { session_start: "the provider", model_changed: "the model switch", price_table: "the price table" };

type Unpriced = { provider: string; model: string };

/** Ticket 04: an unknown price reads "unknown", never $0 or nothing. Codex runs under the ChatGPT plan (ADR-0007). */
const unpricedLabel = (u: Unpriced) => (u.provider === "codex" ? "unknown (ChatGPT plan)" : "unknown");

/** A cost cell: the amount at a glance, the core's full cost text on hover; or, with no price, why not. */
function CostCell({ cost, text, unpriced, total }: { cost: any; text: string; unpriced?: Unpriced; total?: any }) {
  if (cost) return <span title={text}>{money(cost)}</span>;
  // A total that is not one cost: its known parts, then the turns it leaves out ("$0.42 + 2 turns at unknown prices").
  if (total?.costs) return <span title={text}>{totalWords(total)}</span>;
  if (unpriced) return <span class="muted" title={`No price for ${unpriced.model} (${unpriced.provider})`}>{unpricedLabel(unpriced)}</span>;
  return <span title={text}>{text}</span>;
}

/** Why some turns have no cost, and how to give them one: one line per provider and model. */
function UnpricedHint({ unpriced }: { unpriced: Unpriced[] }) {
  if (unpriced.length === 0) return null;
  return (
    <p class="key muted" id="unpriced">
      {unpriced.map((u) =>
        u.provider === "codex"
          ? `Codex runs on your ChatGPT plan, so it is not billed per token. No API price is known for ${u.model}; to see what it would cost, add a row for it to ~/.quartermaster/prices/codex.json. `
          : `No price is known for ${u.model} (${u.provider}); add a row for it to ~/.quartermaster/prices/${u.provider}.json to see its cost. `,
      )}
    </p>
  );
}

/** The latest context, large: each kind with its tokens, and the whole against the limit. */
function ContextNow({ turn, limit }: { turn: any; limit: number | null }) {
  const total: number = turn.total;
  return (
    <section id="context-now">
      <p class="context-now-head">
        <strong>{`Context now: ${tokens(total)}`}</strong>
        <span class="muted">{limit ? ` of ${tokens(limit)} (${percent(total / limit)})` : " (no limit known)"}</span>
      </p>
      {limit !== null && <Meter share={total / limit} />}
      {/* Apart from the limit's meter, and said to be the make-up of the figure, not a full context (critique usage#1). */}
      <p class="made-of muted">Context breakdown · estimated</p>
      <Bar turn={turn} scale={total} big />
      <ul class="legend">
        {CATEGORIES.filter(([key]) => key === "system_prompt" ? turn.categories[key] > 0 : turn.categories[key] !== undefined).map(([key, label]) => (
          <li>
            <span class={`swatch ${key}`} />
            {` ${label} `}
            <span class="muted">{`${tokens(turn.categories[key])}`}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The context against the limit, as a thin bar. */
function Meter({ share }: { share: number }) {
  return (
    <div class={`limit-meter${share > 0.8 ? " full" : ""}`} title={`${percent(share)} of the context limit`}>
      <span style={`width:${Math.min(100, share * 100)}%`} />
    </div>
  );
}

/** The usage of session `id`; `embedded` (in the drawer) leaves out the heading and the way back to the session. */
export function UsageView({ id, embedded = false }: { id: string; embedded?: boolean }) {
  return <>
    {!embedded && <BackToSession id={id} />}
    {!embedded && <h2>Usage</h2>}
    <SessionSavings id={id} />
    <UsageDetails key={id} id={id} embedded={embedded} />
  </>;
}

function UsageDetails({ id, embedded }: { id: string; embedded: boolean }) {
  const [attempt, retry] = useState(0);
  const cost = useLoad(() => api(`/api/sessions/${encodeURIComponent(id)}/cost`));
  const initial = useLoad(() => loadContext(id, "latest"));
  // Coverage and turn labels can arrive independently of the current split.
  const metadata = useLoad(() => api(requestsPath(id)).catch(() => null));
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof loadContext>> | null>();
  useEffect(() => {
    if (!expanded || !initial?.deferred) return;
    const controller = new AbortController();
    loadContext(id, "full", controller.signal, initial.snapshot)
      .then(report => { if (!controller.signal.aborted) setHistory(report); })
      .catch(() => { if (!controller.signal.aborted) setHistory(null); });
    return () => controller.abort();
  }, [id, expanded, initial, attempt]);
  const context = history ?? initial;
  if (!cost || !context) return null;
  const heads: { turn: number; message: string | null }[] = metadata?.turns ?? [];
  const reveal = (e: Event) => {
    if ((e.currentTarget as HTMLDetailsElement).open) setExpanded(true);
  };
  const pending = <p role="status">{history === null ? <>Context history unavailable. <button type="button" onClick={() => { setHistory(undefined); retry(n => n + 1); }}>Retry</button></> : "Loading context history…"}</p>;
  // The per-turn bars compare the turns with each other: the largest fills its cell. The limit is said beside each.
  const scale = Math.max(0, ...context.turns.map((t: any) => t.total ?? 0));
  const latest = [...context.turns].reverse().find((t: any) => t.request !== null);
  const unpriced: Unpriced[] = [];
  for (const turn of cost.turns) {
    const u = turn.priceUnknown;
    if (u && !unpriced.some((x) => x.provider === u.provider && x.model === u.model)) unpriced.push(u);
  }
  const responded = cost.turns.filter((t: any) => t.cost || t.priceUnknown);
  const allUnpriced = responded.length > 0 && responded.every((t: any) => t.priceUnknown);
  const newOf = (t: any) => t.input + t.cacheWrite;

  const contexts = new Map<number, any>(context.turns.map((turn: any) => [turn.turn, turn]));
  const messages = new Map(heads.map(h => [h.turn, h.message]));
  const rows = context.deferred ? [] : cost.turns.map((turn: any) => {
    const c = contexts.get(turn.turn);
    const message = messages.get(turn.turn) ?? "";
    return (
      <tr>
        <td class="num">{String(turn.turn)}</td>
        <td class="turn-message" title={message}>
          <span class="clamp">{message}</span>
          {embedded && c?.request != null && <button type="button" class="link" aria-label={`Inspect requests for turn ${turn.turn}`}
            onClick={() => showTurn({ tab: "inspector", turn: turn.turn })}>Inspect requests</button>}
        </td>
        <td class="context" title={c?.request === null ? c.reason : c ? `${count(c.total)} tokens sent by request ${c.request}${c.countedLocally ? " (counted locally)" : ""}` : undefined}>
          {c && c.request !== null && (
            <div>
              <Bar turn={c} scale={scale} />
              <span class="num" title={c.limit.tokens ? `Of ${tokens(c.limit.tokens)} from ${LIMIT_SOURCES[c.limit.source] ?? "?"}` : undefined}>{`${tokens(c.total)}${c.share === null ? "" : ` · ${percent(c.share)}`}`}</span>
            </div>
          )}
        </td>
        <td class="num" title={`${count(turn.tokens.input)} input + ${count(turn.tokens.cacheWrite)} cache writes`}>
          {tokens(newOf(turn.tokens))}
        </td>
        <td class="num" title={`${count(turn.tokens.cacheRead)} tokens`}>
          {tokens(turn.tokens.cacheRead)}
        </td>
        <td class="num" title={`${count(turn.tokens.output)} tokens`}>
          {tokens(turn.tokens.output)}
        </td>
        <td class="num">
          <CostCell cost={turn.cost} text={turn.costText} unpriced={turn.priceUnknown} />
        </td>
      </tr>
    );
  });
  const all = cost.total.tokens;

  return (
    <>
      <Notes notes={cost.notes} />
      {context.notice && (
        <p class="notice" role="status">
          {context.notice}
        </p>
      )}
      {latest && <ContextNow turn={latest} limit={latest.limit.tokens} />}
      {cost.turns.length ? <p class="usage-overview">
        <span>{cost.turns.length} {cost.turns.length === 1 ? "turn" : "turns"} · {tokens(all.output)} output tokens</span>
        <strong><CostCell cost={cost.total.cost} text={cost.total.costText} unpriced={allUnpriced ? responded[0].priceUnknown : undefined} total={cost.total} /></strong>
      </p> : <p class="muted">Usage will appear after the first reply.</p>}
      <OutputDetails key={id} id={id} />
      {cost.turns.length > 0 && <details class="usage-turns" onToggle={reveal}>
        <summary>Usage by turn</summary>
      {context.deferred ? pending : <div class="usage-breakdown">
        <p class="key muted compact-key">Tokens by turn · estimated breakdown</p>
        <p class="key muted wide-key">By turn, in tokens; the kinds are estimated. Hover a heading for what it counts.</p>
        <table id="context-turns">
          <thead>
            <tr>
              <th class="num">turn</th>
              <th title="The message that opened the turn">message</th>
              <th
                title="Each percentage uses the limit in effect when the request was sent. Bars compare turns."
              >
                context
              </th>
              <th class="num" title="Sent fresh over the turn's requests: input and cache writes">
                new
              </th>
              <th class="num" title="Read from cache over the turn's requests">
                cached
              </th>
              <th class="num" title="Written by the model over the turn's requests">
                out
              </th>
              <th class="num">cost</th>
            </tr>
          </thead>
          <tbody>
            {rows}
            <tr class="total">
              <td>total</td>
              <td />
              <td />
              <td class="num" title={`${count(newOf(all))} tokens`}>
                {tokens(newOf(all))}
              </td>
              <td class="num" title={`${count(all.cacheRead)} tokens`}>
                {tokens(all.cacheRead)}
              </td>
              <td class="num" title={`${count(all.output)} tokens`}>
                {tokens(all.output)}
              </td>
              <td class="num">
                <CostCell cost={cost.total.cost} text={cost.total.costText} unpriced={allUnpriced ? responded[0].priceUnknown : undefined} total={cost.total} />
              </td>
            </tr>
          </tbody>
        </table>
      </div>}
      </details>}
      <Coverage value={cost.coverage} requests={metadata?.requests} />
      {metadata === null && <p>Request activity and turn labels unavailable.</p>}
      <UnpricedHint unpriced={unpriced} />
      {/* A chief or a worker: the Session Tree's total by unit (milestone ten, ticket 07). */}
      {hasTree(id) && <TreeTotal id={id} />}
      {(context.largestParts.length > 0 || (context.deferred && latest)) && <details class="largest" onToggle={reveal}>
        <summary>{context.lastRequest === null ? "Largest parts" : `Largest parts of the last request (${context.lastRequest})`}</summary>
        {context.deferred ? pending : context.largestParts.length === 0 ? (
          <p>No successful request.</p>
        ) : (
          <table id="largest-parts">
            <thead>
              <tr>
                <th class="num">turn</th>
                <th>part</th>
                <th class="num">≈ tokens</th>
                <th>cache</th>
                <th>starts with</th>
              </tr>
            </thead>
            <tbody>
              {context.largestParts.map((p: any) => (
                <tr>
                  <td class="num">{String(p.turn)}</td>
                  <td>{partLabel(p.category)}</td>
                  <td class="num">{count(p.estimatedTokens)}</td>
                  <td>{p.cached ? "cached" : p.partlyCached ? `partly, ≈ ${count(p.cachedTokens)}` : ""}</td>
                  <td class="excerpt" title={p.excerpt}>
                    {p.excerpt}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </details>}
    </>
  );
}

const LABELS = Object.fromEntries(CATEGORIES);

/**
 * A stacked bar of the turn's categories, its full width being `scale` tokens. A kind too
 * small to see is left out rather than drawn as a sliver between separators (critique usage#5):
 * under 0.5% of the large bar, 3% of a turn's short one.
 */
function Bar({ turn, scale, big = false }: { turn: any; scale: number; big?: boolean }) {
  const segments = shownSegments(
    CATEGORIES.map(([key]) => key),
    turn.categories,
    scale,
    big ? 0.5 : 3,
  );
  return (
    <div class={`context-bar${big ? " big" : ""}`}>
      {segments.map(({ key, width }) => (
        <span class={`seg ${key}`} style={`width:${width}%`} title={`${LABELS[key]}: ≈ ${count(turn.categories[key])} tokens`} />
      ))}
    </div>
  );
}
