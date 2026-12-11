/**
 * A session's usage, turn by turn: what each turn's context came to against
 * the model's limit (the Context Usage Report, src/context-report.ts), what
 * its requests sent new, read from cache and got back, and what it cost (the
 * cost report, `qm cost`). Then the largest parts of the last request, folded.
 * Every figure comes from the core; this only lays it out.
 */
import { api } from "../api.ts";
import { count, money, percent, tokens } from "../format.ts";
import { Notes, useLoad } from "../components/common.tsx";
import { partLabel, requestsPath } from "./inspector.tsx";
import { BackToSession } from "./session.tsx";

const CATEGORIES: [key: string, label: string][] = [
  ["system_prompt", "system prompt"],
  ["tool_definitions", "tool definitions"],
  ["user_message", "user messages"],
  ["model_reply", "model replies"],
  ["tool_result", "tool results"],
];

const LIMIT_SOURCES: Record<string, string> = { session_start: "the provider", model_changed: "the model switch", price_table: "the price table" };

async function load(id: string) {
  const base = `/api/sessions/${encodeURIComponent(id)}`;
  const [cost, context, requests] = await Promise.all([api(`${base}/cost`), api(`${base}/context`), api(requestsPath(id))]);
  return { cost, context, heads: requests.turns as { turn: number; message: string | null }[] };
}

/** A cost cell: the amount at a glance, the core's full cost text on hover; or the core's words when there is no amount. */
function CostCell({ cost, text }: { cost: any; text: string }) {
  return <span title={text}>{cost ? money(cost) : text}</span>;
}

/** The usage of session `id`; `embedded` (in the drawer) leaves out the heading and the way back to the session. */
export function UsageView({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const loaded = useLoad(() => load(id));
  if (!loaded) return null;
  const { cost, context, heads } = loaded;
  const limit: number | null = context.limit.tokens;
  const scale = limit ?? Math.max(0, ...context.turns.map((t: any) => t.total ?? 0));
  const newOf = (t: any) => t.input + t.cacheWrite;

  const rows = cost.turns.map((turn: any) => {
    const c = context.turns.find((t: any) => t.turn === turn.turn);
    const message = heads.find((h) => h.turn === turn.turn)?.message ?? "";
    return (
      <tr>
        <td class="num">{String(turn.turn)}</td>
        <td class="turn-message" title={message}>
          {message}
        </td>
        <td class="context" title={c?.request === null ? c.reason : c ? `${count(c.total)} tokens sent by request ${c.request}${c.countedLocally ? " (counted locally)" : ""}` : undefined}>
          {c && c.request !== null && (
            <div>
              <Bar turn={c} scale={scale} />
              <span class="num">{`${tokens(c.total)}${c.share === null ? "" : ` · ${percent(c.share)}`}`}</span>
            </div>
          )}
        </td>
        <td class="num" title={`${count(newOf(turn.tokens))} tokens`}>
          {tokens(newOf(turn.tokens))}
        </td>
        <td class="num" title={`${count(turn.tokens.cacheRead)} tokens`}>
          {tokens(turn.tokens.cacheRead)}
        </td>
        <td class="num" title={`${count(turn.tokens.output)} tokens`}>
          {tokens(turn.tokens.output)}
        </td>
        <td class="num">
          <CostCell cost={turn.cost} text={turn.costText} />
        </td>
      </tr>
    );
  });
  const all = cost.total.tokens;

  return (
    <>
      {!embedded && <BackToSession id={id} />}
      {!embedded && <h2>{`Usage of session ${id}`}</h2>}
      <Notes notes={cost.notes} />
      {context.notice && (
        <p class="notice" role="status">
          {context.notice}
        </p>
      )}
      <p class="key muted">
        {`context: what the turn's last request sent, ${limit ? `against the ${tokens(limit)} limit (from ${LIMIT_SOURCES[context.limit.source] ?? "?"})` : "no limit known"}; its colours are estimated by kind. new, cached and out add up the turn's requests: sent fresh, read from cache, and written by the model.`}
      </p>
      <Legend />
      <table id="context-turns">
        <thead>
          <tr>
            <th class="num">turn</th>
            <th>message</th>
            <th>context</th>
            <th class="num">new</th>
            <th class="num">cached</th>
            <th class="num">out</th>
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
              <CostCell cost={cost.total.cost} text={cost.total.costText} />
            </td>
          </tr>
        </tbody>
      </table>
      <details class="largest">
        <summary>{context.lastRequest === null ? "Largest parts" : `Largest parts of request ${context.lastRequest}`}</summary>
        {context.largestParts.length === 0 ? (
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
      </details>
    </>
  );
}

/** A stacked bar of the turn's categories, its full width being `scale` tokens. */
function Bar({ turn, scale }: { turn: any; scale: number }) {
  return (
    <div class="context-bar">
      {CATEGORIES.map(([key, label]) => {
        const n: number = turn.categories[key];
        const width = scale > 0 ? (100 * n) / scale : 0;
        return <span class={`seg ${key}`} style={`width:${width}%`} title={`${label}: ≈ ${count(n)} tokens`} />;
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
