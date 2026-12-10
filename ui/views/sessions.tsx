/** The sessions list: every recorded session, newest first, with the totals by provider and unit. */
import { api } from "../api.ts";
import { when } from "../format.ts";
import { SessionLink, Table, useLoad } from "../components/common.tsx";

export function SessionsView() {
  const list = useLoad(() => api("/api/sessions"));
  if (!list) return null;
  if (list.sessions.length === 0)
    return (
      <>
        <h2>Sessions</h2>
        <p>{`No sessions yet in ${list.dir}.`}</p>
      </>
    );
  const statusOf = new Map<string, string>(list.sessions.map((s: any) => [s.id, s.status]));
  const rows = list.sessions.map((s: any) => [
    when(s.started),
    <SessionLink id={s.id} status={s.status} />,
    // A session named in started_from may have no record; then it is shown, not linked.
    s.from ? statusOf.has(s.from) ? <SessionLink id={s.from} status={statusOf.get(s.from)} /> : s.from : "-",
    s.provider ?? "?",
    s.model ?? "?",
    String(s.turns),
    s.costText,
    s.statusText,
    s.cwd ?? "?",
  ]);
  return (
    <>
      <h2>Sessions</h2>
      <Table headings={["started (UTC)", "session", "from", "provider", "model", "turns", "cost", "status", "folder"]} rows={rows} id="sessions" />
      <ul class="totals">
        {[...list.totals, ...list.unpriced].map((t: any) => (
          <li>{t.text}</li>
        ))}
      </ul>
    </>
  );
}
