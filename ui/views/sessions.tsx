import { Beacon } from "../components/team.tsx";
import { useEffect, useState } from "preact/hooks";
import { go } from "../state/route.ts";
/** The sessions list: every recorded session, newest first, with the totals by provider and unit. */
import { api } from "../api.ts";
import { localTime, shortFigures } from "../format.ts";
import { SessionLink, Table, useLoad } from "../components/common.tsx";
import { entryOf, listed, needsAttention, openListed, sessionName, statusWords, type ListEntry } from "../state/session-list.ts";
import { sharedCostUnit } from "../state/session-words.ts";

export function SessionsView() {
  const [search, setSearch] = useState("");
  const list = useLoad(() => api("/api/sessions"));
  const first = list?.sessions.length === 0;
  // Nothing can start before a provider is connected, so on a first run that is the one thing to do.
  const [connected, setConnected] = useState<boolean>();
  useEffect(() => {
    if (first) api("/api/providers").then(({ providers }) => setConnected(providers.some((p: { loggedIn: boolean }) => p.loggedIn)), () => setConnected(true));
  }, [first]);
  if (!list) return <p role="status" class="team-status"><Beacon active />Loading conversations…</p>;
  const waiting = listed.value.filter(needsAttention);
  if (first && connected === undefined) return <p role="status" class="team-status"><Beacon active />Loading…</p>;
  if (first)
    return (
      <section class="session-welcome">
        {connected ? <>
          <h2>Start a session</h2>
          <p>Start in your default project folder, or choose a project to work in.</p>
          <div class="start-modes">
            <button class="welcome-action" type="button" onClick={() => go({view:"new"})}>Start a session</button>
            <button type="button" onClick={() => go({view:"new", choose:true})}>Choose a project</button>
          </div>
        </> : <>
          <h2>Connect a provider</h2>
          <p>Quartermaster works through your own Anthropic API key, GitHub Copilot or ChatGPT account. Connect one, then start your first session.</p>
          <div class="start-modes">
            <button class="welcome-action" type="button" onClick={() => go({view:"providers", returnTo: {view:"new"}})}>Connect a provider</button>
          </div>
        </>}
        <details><summary>Where sessions are stored</summary><code>{list.dir}</code></details>
      </section>
    );
  const statusOf = new Map<string, string>(list.sessions.map((s: any) => [s.id, s.status]));
  // The provider and unit every cost shares, said once in the heading.
  const costs = sharedCostUnit(list.sessions.map((s: any) => s.costText));
  const query = search.trim().toLowerCase();
  const rows = list.sessions.flatMap((s: any, i: number) => {
    // Where it stands as the sidebar says it, kept live by the list's stream; the list as loaded until that arrives.
    const entry: ListEntry = entryOf(s.id) ?? s;
    if (query && ![s.title, s.id, s.cwd, s.model, s.provider, statusWords(entry)].some(x => x?.toLowerCase().includes(query))) return [];
    return [[
      localTime(s.started),
      <span class="record-title"><SessionLink id={s.id} status={entry.status} /></span>,
      // A session named in started_from may have no record; then it is shown, not linked.
      s.from ? statusOf.has(s.from) ? <SessionLink id={s.from} status={statusOf.get(s.from)} /> : "Earlier conversation" : null,
      s.provider ?? "?",
      s.model ?? "?",
      String(s.turns),
      <span title={costs.cells[i]}>{shortFigures(costs.cells[i]!)}</span>,
      statusWords(entry),
      // Cut from the left by the stylesheet when the column is narrow, so its last parts stay; the whole path on hover.
      s.cwd ? <span class="folder" dir="ltr" title={s.cwd}>{s.cwd}</span> : "?",
    ]];
  });
  const totals = [...list.totals, ...list.unpriced];
  return (
    <>
      <h2>Sessions</h2>
      <div class="start-modes"><button type="button" onClick={() => go({view:"new"})}>Start a session</button><button onClick={() => go({view:"projects"})}>Open projects</button></div>
      {waiting.length > 0 && <section aria-label="Needs attention">
        <h3>Needs you · {waiting.length}</h3>
        <div class="start-modes">{waiting.slice(0,3).map(entry => <button key={entry.id} onClick={() => openListed(entry)}>
          {sessionName(entry.id)} · {statusWords(entry)}
        </button>)}</div>
      </section>}
      <div class="record-search">
        <input type="search" placeholder="Filter by title, folder, model or status" aria-label="Filter session records" value={search} onInput={event => setSearch(event.currentTarget.value)} />
        <span role="status">{rows.length} of {list.sessions.length} {list.sessions.length === 1 ? "record" : "records"}</span>
      </div>
      {!rows.length && <p>No matching sessions. <button type="button" onClick={() => setSearch("")}>Clear search</button></p>}
      <div class="record-table" role="region" aria-label="Session records" tabIndex={0}>
      <Table
        headings={["started", "session", "from", "provider", "model", "turns", costs.unit ? `cost (${costs.unit})` : "cost", "status", "folder"]}
        rows={rows}
        numeric={[5, 6]}
        id="sessions"
      />
      </div>
      {query && <h3>All sessions</h3>}
      {totals.map((t: any) => (
        <p class="totals" title={t.text}>{shortFigures(t.text.charAt(0).toUpperCase() + t.text.slice(1))}</p>
      ))}
    </>
  );
}
