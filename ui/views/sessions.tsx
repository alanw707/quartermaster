import { go } from "../state/route.ts";
/** The sessions list: every recorded session, newest first, with the totals by provider and unit. */
import { api } from "../api.ts";
import { localTime } from "../format.ts";
import { SessionLink, Table, useLoad } from "../components/common.tsx";
import { entryOf, statusWords, type ListEntry } from "../state/session-list.ts";
import { sharedCostUnit } from "../state/session-words.ts";

export function SessionsView() {
  const list = useLoad(() => api("/api/sessions"));
  if (!list) return null;
  if (list.sessions.length === 0)
    return (
      <section class="session-welcome">
        <h2>Start a session</h2>
        <p>Choose a project folder and a model, then describe what you want to change.</p>
        <button type="button" onClick={() => go({view:"new"})}>Choose a project</button>
        <details><summary>Where sessions are stored</summary><code>{list.dir}</code></details>
      </section>
    );
  const statusOf = new Map<string, string>(list.sessions.map((s: any) => [s.id, s.status]));
  // The provider and unit every cost shares, said once in the heading.
  const costs = sharedCostUnit(list.sessions.map((s: any) => s.costText));
  const rows = list.sessions.map((s: any, i: number) => {
    // Where it stands as the sidebar says it, kept live by the list's stream; the list as loaded until that arrives.
    const entry: ListEntry = entryOf(s.id) ?? s;
    return [
      localTime(s.started),
      <SessionLink id={s.id} status={entry.status} />,
      // A session named in started_from may have no record; then it is shown, not linked.
      s.from ? statusOf.has(s.from) ? <SessionLink id={s.from} status={statusOf.get(s.from)} /> : s.from : "-",
      s.provider ?? "?",
      s.model ?? "?",
      String(s.turns),
      costs.cells[i],
      statusWords(entry),
      // Cut from the left by the stylesheet when the column is narrow, so its last parts stay; the whole path on hover.
      s.cwd ? <span class="folder" dir="ltr" title={s.cwd}>{s.cwd}</span> : "?",
    ];
  });
  const totals = [...list.totals, ...list.unpriced];
  return (
    <>
      <h2>Sessions</h2>
      <Table
        headings={["started", "session", "from", "provider", "model", "turns", costs.unit ? `cost (${costs.unit})` : "cost", "status", "folder"]}
        rows={rows}
        numeric={[5, 6]}
        id="sessions"
      />
      {totals.map((t: any) => (
        <p class="totals">{t.text.charAt(0).toUpperCase() + t.text.slice(1)}</p>
      ))}
    </>
  );
}
