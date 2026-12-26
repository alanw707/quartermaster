import { Beacon } from "../components/team.tsx";
import { useEffect, useState } from "preact/hooks";
import { go, openSessionView } from "../state/route.ts";
/** The sessions list: every conversation, the latest worked on first, with the totals by provider and unit. */
import { api } from "../api.ts";
import { localTime, plural, shortFigures } from "../format.ts";
import { SessionLink, Table, useLoad } from "../components/common.tsx";
import { conversations, entryOf, listed, needsAttention, openListed, sessionName, statusWords, type ListEntry } from "../state/session-list.ts";
import { sharedCostUnit } from "../state/session-words.ts";

/** When it was last worked on: the latest of its end, its latest turn, its latest message and its start. */
const lastActive = (e: ListEntry) => [e.endedAt, e.workedAt, e.askedAt, e.started].reduce<string>((latest, time) => time && time > latest ? time : latest, "");

/** "today 14:20", "yesterday 09:05", else the date and time: the recent ones are told apart at a glance. */
function when(iso: string) {
  const full = localTime(iso);
  const day = (ago: number) => { const date = new Date(); date.setDate(date.getDate() - ago); return localTime(date.toISOString()).slice(0, 10); };
  if (full.startsWith(day(0))) return "today" + full.slice(10);
  if (full.startsWith(day(1))) return "yesterday" + full.slice(10);
  return full;
}

export function SessionsView() {
  const [search, setSearch] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  const list = useLoad(() => api("/api/sessions"));
  // "today" and "yesterday" move on with a page left open past midnight.
  const [, setMinute] = useState(0);
  useEffect(() => { const timer = setInterval(() => setMinute(m => m + 1), 60_000); return () => clearInterval(timer); }, []);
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
  const costOf = new Map<string, string>(list.sessions.map((s: any, i: number) => [s.id, costs.cells[i]!]));
  // Where each stands as the sidebar says it, kept live by the list's stream; the list as loaded until that arrives.
  const entries: ListEntry[] = list.sessions.map((s: any) => entryOf(s.id) ?? s);
  // A worker belongs to its chief's row, and an automatic continuation to its conversation's.
  const all = conversations(entries);
  const workers = new Map<string, number>();
  for (const e of all) if (e.brief) workers.set(e.brief.chief, (workers.get(e.brief.chief) ?? 0) + 1);
  // A worker whose chief has no record, or that waits for the developer, has its own row too.
  const ids = new Set(all.map(e => e.id));
  const chiefs = all.filter(e => !e.brief || !ids.has(e.brief.chief) || needsAttention(e));
  const empty = chiefs.filter(e => !e.title && !e.turns && !e.live && !needsAttention(e));
  const query = search.trim().toLowerCase();
  // The earlier parts an automatic continuation replaced: searched with the conversation they belong to.
  const byId = new Map(entries.map(e => [e.id, e]));
  const parts = (entry: ListEntry) => {
    // The row carries the conversation's name; the record's own words are on its entry.
    const found = [entry, byId.get(entry.id) ?? entry];
    const seen = new Set([entry.id]);
    for (let id = entry.autoFrom; id && !seen.has(id) && byId.has(id); id = byId.get(id)!.autoFrom) {
      seen.add(id);
      found.push(byId.get(id)!);
    }
    return found;
  };
  const has = (values: (string | undefined)[]) => values.some(x => x?.toLowerCase().includes(query));
  const words = (s: ListEntry) => [s.title, s.latest, s.id, s.cwd];
  // An earlier part is found by what was said in it; its model and status are not the row's.
  const matches = (s: ListEntry) => has([sessionName(s.id, s), ...words(s), s.model, s.provider, statusWords(s), s.brief?.chief]) || parts(s).some(part => has(words(part)));
  // A search looks through everything, workers and empty sessions too.
  const shown = (query
    ? all.filter(matches)
    : showEmpty ? chiefs : chiefs.filter(e => !empty.includes(e))
  ).sort((a, b) => lastActive(b).localeCompare(lastActive(a)));
  const rows = shown.map(entry => {
    const folder = entry.cwd?.split(/[\\/]/).filter(Boolean).pop();
    const latest = entry.latest;
    const cost = costOf.get(entry.id)!;
    return [
      <span title={"Started " + localTime(entry.started)}>{when(lastActive(entry))}</span>,
      <>
        <span class="record-title"><SessionLink id={entry.id} status={entry.status} /></span>
        {latest && <span class="record-detail" title={latest}>Latest: {latest}</span>}
        {entry.autoFrom && statusOf.has(entry.autoFrom) && <span class="record-detail record-from">Continued from <a href="#" class="session-link" data-session-link={entry.autoFrom} onClick={event => {
          event.preventDefault();
          openSessionView(entry.autoFrom!, statusOf.get(entry.autoFrom!));
        }}>an earlier part</a></span>}
        {/* A session named in started_from may have no record; then it is shown, not linked. */}
        {entry.from && !entry.autoFrom && <span class="record-detail record-from">From {statusOf.has(entry.from) ? <SessionLink id={entry.from} status={statusOf.get(entry.from)} /> : "an earlier conversation"}</span>}
        {workers.has(entry.id) && <button type="button" class="record-workers" onClick={() => setSearch(entry.id)}>{plural(workers.get(entry.id)!, "worker")}</button>}
      </>,
      <>
        <span class="record-project" title={entry.cwd}>{folder ?? "?"}</span>
        <span class="record-detail" title={entry.provider}>{entry.model ?? "?"}</span>
      </>,
      statusWords(entry),
      entry.turns ? String(entry.turns) : "",
      <span title={cost}>{shortFigures(cost)}</span>,
    ];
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
        <input type="search" placeholder="Title, message, folder, model or status" aria-label="Filter session records" value={search} onInput={event => setSearch(event.currentTarget.value)} />
        <span role="status">{query ? `${plural(shown.length, "match", "matches")} of ${all.length}` : plural(shown.length, "session")}</span>
        {!query && empty.length > 0 && <button type="button" aria-pressed={showEmpty} onClick={() => setShowEmpty(!showEmpty)}>{showEmpty ? "Hide" : "Show"} {plural(empty.length, "empty session")}</button>}
      </div>
      {!rows.length && (query
        ? <p>No matching sessions. <button type="button" onClick={() => setSearch("")}>Clear search</button></p>
        : <p>Only empty sessions so far.</p>)}
      {rows.length > 0 && <div class="record-table" role="region" aria-label="Session records" tabIndex={0}>
      <Table
        headings={["last active", "session", "project", "status", "turns", costs.unit ? `cost (${costs.unit})` : "cost"]}
        rows={rows}
        numeric={[4, 5]}
        id="sessions"
      />
      </div>}
      {/* The totals are of every record, so say so when the rows are not all of them. */}
      {totals.length > 0 && rows.length < entries.length && <h3>All sessions, hidden ones included</h3>}
      {totals.map((t: any) => (
        <p class="totals" title={t.text}>{shortFigures(t.text.charAt(0).toUpperCase() + t.text.slice(1))}</p>
      ))}
    </>
  );
}
