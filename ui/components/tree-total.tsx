import { treeOutput } from "../../src/output-profile.ts";
import type { CostReport } from "../../src/sessions.ts";
import { count } from "../format.ts";
import { Coverage } from "./coverage.tsx";
import type { PriceCoverage } from "../../src/coverage.ts";
/**
 * The Usage tab's Session Tree total (milestone ten, ticket 07): for a session in a tree with
 * workers, the chief's and each worker's cost and the tree's totals, one per provider and unit,
 * notional apart from billed, as `qm cost --tree` gives them (`GET /api/sessions/:id/tree`).
 * Every figure comes from the core; this only lays it out.
 */
import { api } from "../api.ts";
import { listed, openListed, statusWords, type ListEntry } from "../state/session-list.ts";
import { treeOf, workerCount } from "../../src/workers/tree.ts";
import { Link, useLoad } from "./common.tsx";

type TreeSession = Pick<CostReport, "turns"> & { depth: number; brief?: { job: number }; session: ListEntry; total: CostReport["total"] };
type Total = { text: string };
type Tree = { coverage: PriceCoverage; root: string; sessions: TreeSession[]; totals: Total[]; unpriced: Total[] };

/** Whether session `id` is in a tree with workers, by the session list: only then is the total shown. */
export function hasTree(id: string): boolean {
  const tree = treeOf(listed.value, id);
  return tree !== undefined && workerCount(tree) > 0;
}

export function TreeTotal({ id }: { id: string }) {
  const tree = useLoad(() => api(`/api/sessions/${encodeURIComponent(id)}/tree`) as Promise<Tree>);
  if (!tree) return null;
  const output = treeOutput(tree.sessions);
  const totals = [...tree.totals, ...tree.unpriced];
  return (
    <section id="tree-total">
      <h3>{`Session Tree: the chief and ${tree.sessions.length - 1} worker${tree.sessions.length === 2 ? "" : "s"}`}</h3>
      <details class="worker-cost-detail"><summary>Cost by worker</summary>
      <p class="tree-output">{count(output.total)} recorded output tokens · {count(output.chief)} chief · {count(output.workers)} workers
        {output.localTurns > 0 && " (includes local estimates)"}</p>
      <table class="tree-sessions">
        <thead>
          <tr>
            <th>session</th>
            <th>model</th>
            <th>status</th>
            <th>cost</th>
          </tr>
        </thead>
        <tbody>
          {tree.sessions.map((s) => (
            <tr key={s.session.id} data-session={s.session.id} class={s.session.id === id ? "current" : undefined}>
              <td style={`--tree-indent:${s.depth * 1.25}em`}>
                {s.session.id === id ? (
                  <strong>{s.depth === 0 ? "chief (this session)" : `job ${s.brief?.job ?? "?"} (this session)`}</strong>
                ) : (
                  <Link action={() => openListed(s.session)}>{s.depth === 0 ? "chief" : `job ${s.brief?.job ?? "?"}`}</Link>
                )}
              </td>
              <td>{s.session.model ?? "?"}</td>
              <td>{statusWords(s.session)}</td>
              <td>{s.total.costText}<br />{count(s.total.tokens.output)} output tokens{s.turns.some(t => t.countedLocally) && " (includes estimates)"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </details>
      <Coverage value={tree.coverage} />
      <p class="key muted">Totals group costs by provider, unit and billing basis.</p>
      <ul class="tree-totals">
        {totals.length === 0 ? <li>no usage</li> : totals.map((t) => <li key={t.text}>{t.text}</li>)}
      </ul>
    </section>
  );
}
