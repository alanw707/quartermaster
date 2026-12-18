import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { openSessions } from "../state/sessions.ts";
import { listed, sessionName } from "../state/session-list.ts";
import { Beacon } from "../components/team.tsx";
import { EarlierMessages } from "../components/history.tsx";
import { endStatus } from "../state/session-words.ts";
import { Coverage } from "../components/coverage.tsx";
/**
 * A past session: the exchange as recorded under a one-line head of its
 * facts, then its Handoff, cost per turn (with the way to reprice it and to
 * its usage), the Session Chain it belongs to, and its requests.
 */
import { api } from "../api.ts";
import { count, localTime } from "../format.ts";
import { drawerOpen, drawerTab } from "../state/drawer.ts";
import { readyHandoff, type ReadyHandoff } from "../state/handoff.ts";
import { go } from "../state/route.ts";
import { Link, Notes, SessionLink, StartFacts, Table, useLoad, type StartFactsBody } from "../components/common.tsx";
import { shortFolder } from "./live.tsx";
import { ExchangeList } from "../components/exchange.tsx";
import { notVerifiedMark } from "../components/checks.tsx";
import type { VerdictView } from "../state/verification.ts";
import { HandoffPanel, HandoffStarted } from "../components/handoff.tsx";
import { requestsPath, type RequestList } from "../state/requests.ts";
import { lazy } from "../lazy.tsx";
import { ContinueOffer } from "../components/continue-offer.tsx";
import { WorktreeOffer } from "../components/worktree-offer.tsx";
import { useDetailsKey } from "../components/tool-card.tsx";
import { totalWords } from "../state/working-line.ts";

type Loaded = { body: any; pending?: boolean; unavailable?: string[]; cost?: any; chain?: any; handoff: { started: any } | { ready: ReadyHandoff } | null; verdict?: VerdictView };

async function load(id: string, show?: (data: Loaded) => void): Promise<Loaded> {
  const unavailable: string[] = [];
  const optional = <T,>(name: string, request: Promise<T>) => request.catch(() => {
    unavailable.push(name);
    return null;
  });
  const base = `/api/sessions/${encodeURIComponent(id)}`;
  const [body, cost, chain, handoff, verdict] = await Promise.all([
    api(base).then(body => {
      show?.({ body, pending: true, handoff: null });
      return body;
    }),
    optional("cost", api(`${base}/cost`)),
    optional("session history", api(`${base}/chain`)),
    // A Handoff not yet started shows as its panel, its settings' fields loaded.
    optional("handoff", api(`${base}/handoff`).then(async ({ handoff }) =>
      !handoff ? null : handoff.startedSessionId ? { started: handoff } : { ready: await readyHandoff(handoff) },
    )),
    // For the "Not verified" mark (milestone nine): a verdict that cannot be had leaves the replies unmarked.
    api<VerdictView>(`${base}/verdict`).catch(() => undefined),
  ]);
  return { body, cost, chain, handoff, unavailable, ...(verdict ? { verdict } : {}) };
}

/**
 * The page reads as the conversation first (critique past-session#1): a one-line head
 * (`Session <id> · <model> · <folder> · <status> · <cost>`, the rest of the facts behind More,
 * as the live view's head has them), the way on (Continue), the Exchange, then the session's
 * Handoff, Cost, Session Chain and Requests below it. The Requests are left out while the
 * drawer shows the same table on its Inspector tab.
 */
/** The request list, loaded with the Inspector's code when first shown (lazy.tsx). */
const RequestsSection = lazy(() => import("./inspector.tsx").then(m => m.RequestsSection));

export function SessionView({ id }: { id: string }) {
  useDetailsKey();
  const [inspect, setInspect] = useState(false);
  const [initial, setInitial] = useState<Loaded>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true;
    setError(undefined);
    const show = (data: Loaded) => { if (current) setInitial(data); };
    void load(id, show).then(show, reason => {
      if (current) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { current = false; };
  }, [id, attempt]);
  const [fresh, setFresh] = useState<Loaded>();
  const entry = listed.value.find(e => e.id === id);
  const chief = entry?.brief?.chief ?? initial?.body.session.brief?.chief;
  const worker = openSessions.value.get(chief)?.workers.value.get(id);
  const running = worker ? ["running", "cancelling"].includes(worker.state) : (entry ?? initial?.body.session)?.status === "running";
  const activity = worker?.activity ?? (fresh ?? initial)?.body.activity;
  useEffect(() => {
    if (!chief || !initial || initial.pending || initial.body.session.status === "ended") return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    async function refresh() {
      try {
        if (!running) {
          const latest = await load(id);
          if (current) setFresh(latest);
          return;
        }
        const body = await api(`/api/sessions/${encodeURIComponent(id)}`);
        if (current) setFresh({ ...initial!, body });
      } catch {
        // A record can still be flushing when its last event arrives.
        if (++failures >= 3 && !running) return;
      }
      if (current && !(running && worker)) timer = setTimeout(refresh, 1500);
    }
    if (worker && running) {
      // Stream deltas draw immediately. Read the record only at step boundaries.
      timer = setTimeout(refresh, 180);
    } else void refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [id, initial, chief, running, worker?.activity?.steps, worker?.activity?.action]);
  const loaded = fresh ?? initial;
  // Status changes, inspection and worker activity need not rebuild the transcript.
  const transcript = useMemo(() => {
    if (!loaded) return null;
    const { session, exchange } = loaded.body;
    return <ExchangeList items={session.autoFrom ? exchange.filter((item: any) => item.source !== "handoff") : exchange} mark={notVerifiedMark(loaded.verdict)} />;
  }, [loaded?.body, loaded?.verdict]);
  const following = useRef(true);
  useLayoutEffect(() => {
    const view = document.getElementById("view");
    if (!view || !chief || !loaded || initial?.body.session.status === "ended") return;
    // Keep the new text in sight until the reader scrolls up to inspect earlier steps.
    if (following.current) view.scrollTop = view.scrollHeight;
    const track = () => { following.current = view.scrollHeight - view.scrollTop - view.clientHeight < 48; };
    view.addEventListener("scroll", track);
    return () => view.removeEventListener("scroll", track);
  }, [chief, loaded, activity, running]);
  const retryButton = <button type="button" onClick={() => { setFresh(undefined); retry(attempt + 1); }}>Try again</button>;
  if (!loaded || error) return <div class="past-session">
    <h2>{sessionName(id)}</h2>
    {error ? <div role="alert">Couldn’t open conversation. {error} {retryButton}</div>
      : <p class="team-status" role="status"><Beacon active />Opening conversation…</p>}
  </div>;
  const { body, cost, chain, handoff } = loaded;
  const s = body.session;
  const inDrawer = drawerOpen.value && drawerTab.value === "inspector";
  return (
    <div class="past-session">
      <PastHead session={s} start={body.start} total={cost?.total} />
      {body.notice && (
        <p class="notice" role="status">
          {body.notice}
        </p>
      )}
      {s.status === "ended" && <ContinueOffer id={s.id} endReason={s.endReason} />}
      {s.status === "ended" && body.start?.worktree && <WorktreeOffer id={s.id} />}
      {s.status === "interrupted" && (s.recoverable ? <ContinueOffer id={s.id} endReason={undefined} recover /> : <p class="continue-offer">Another qm is still running this session, so it cannot be continued here.</p>)}
      <section id="exchange" aria-label="Exchange">
        <EarlierMessages from={s.autoFrom}/>
        {transcript}
        {chief && running && <div class="worker-now">
          <strong class="team-status"><Beacon active />{activity?.action ?? "Working"}</strong>
          {activity?.action === "Writing" && <p>{activity.reply}</p>}
          {activity?.output && <pre>{activity.output}</pre>}
        </div>}
      </section>
      {loaded.pending && <p class="muted" role="status">Loading session details…</p>}
      {!!loaded.unavailable?.length && <p role="status">Couldn’t load {loaded.unavailable.join(", ")}. {retryButton}</p>}
      {chief ? <details class="worker-details" onToggle={event => setInspect(event.currentTarget.open)}>
        <summary>Cost, session history and requests</summary>
        {cost && <CostTable cost={cost} id="cost" />}
        <ChainSection chain={chain} />
        {!inDrawer && inspect && <ArchiveRequests key={s.status} id={s.id} />}
      </details> : <>
      {/* After the Exchange, as in the live view: the session's Handoff, with a start when none has started from it. */}
      {handoff && ("started" in handoff ? <HandoffStarted handoff={handoff.started} /> : <HandoffPanel ready={handoff.ready} />)}
      {cost && <Notes notes={cost.notes} />}
      <div class="section-head">
        {cost && <strong class="archive-total">{cost.total.costText}</strong>}
        <Link action={() => go({ view: "reprice", id: s.id })}>Reprice on another model</Link>
        <button
          type="button"
          class="small"
          title="Open Usage in the drawer: the context, tokens and cost of each turn"
          onClick={() => {
            drawerTab.value = "usage";
            drawerOpen.value = true;
          }}
        >
          Usage by turn
        </button>
      </div>
      <ChainSection chain={chain} />
      {inDrawer ? (
        <p class="muted" id="requests-in-drawer">
          This session's requests are in the drawer, on Inspector.
        </p>
      ) : (
        <details class="archive-requests" onToggle={event => setInspect(event.currentTarget.open)}>
          <summary>Inspect requests and tool results</summary>
          {inspect && <ArchiveRequests id={s.id} />}
        </details>
      )}
      </>}
    </div>
  );
}

/**
 * A past session's head, one line, like the live view's: the id, model, folder, status and
 * what it cost; the provider, the start time and the start's facts (permission level, project
 * files, extensions) behind More. A yolo session says so on the line.
 */
function PastHead({ session: s, start, total }: { session: any; start?: StartFactsBody; total: any }) {
  const folder = s.cwd ?? "?";
  const status = s.status === "ended" && s.endReason ? endStatus(s.endReason) : s.status;
  return (
    <div class="session-head past-head">
      <div class="head-line">
        <h2 data-conversation={s.id} title={sessionName(s.id, s)}>{sessionName(s.id, s)}</h2>
        <span class="facts" title={`${s.provider ?? "?"}, ${s.model ?? "?"} in ${folder}`}>
          {` · ${s.model ?? "?"} · `}
          <span class="folder">{shortFolder(folder)}</span>
          {start?.worktree && <span class="branch" title={`worktree of ${start.worktree.repo}`}>{` · ${start.worktree.branch}`}</span>}
          {` · ${status}`}
          {totalWords(total) ? ` · ${totalWords(total)}` : ""}
        </span>
        {start?.permissionLevel === "yolo" && <span class="yolo-badge">yolo</span>}
        <details class="head-details">
          <summary>More</summary>
          <div class="head-details-body">
            <p class="start-facts" id="session-facts">{`${s.provider ?? "?"}, ${s.model ?? "?"}, started ${localTime(s.started)} in ${folder}, ${status}`}</p>
            <StartFacts start={start} />
          </div>
        </details>
      </div>
    </div>
  );
}

/** Only load provider diagnostics when someone opens the disclosure. */
function ArchiveRequests({ id }: { id: string }) {
  const result = useLoad(() => api<RequestList>(requestsPath(id)).then(
    list => ({ list }), error => ({ error: String(error) }),
  ));
  if (!result) return <p role="status">Loading requests…</p>;
  if ("error" in result) return <p role="alert" class="error">{result.error}</p>;
  return <RequestsSection id={id} list={result.list} />;
}

/** A session's cost per turn and its total (`cost` as `GET .../cost` gives it). */
export function CostTable({ cost, id }: { cost: any; id: string }) {
  const tokenCells = (t: any) => [count(t.input), count(t.output), count(t.cacheRead), count(t.cacheWrite)];
  const rows = cost.turns.map((turn: any) => [String(turn.turn), ...tokenCells(turn.tokens), turn.costText]);
  rows.push(["total", ...tokenCells(cost.total.tokens), cost.total.costText]);
  return <Table headings={["turn", "input", "output", "cached-read", "cache-write", "cost"]} rows={rows} id={id} numeric={[0, 1, 2, 3, 4]} />;
}

/** The link back to a session from a view of it. */
export function BackToSession({ id }: { id: string }) {
  return (
    <p>
      <Link action={() => go({ view: "session", id })}>Back to the session</Link>
    </p>
  );
}

/**
 * The Session Chain a past session belongs to: links to the sessions before
 * and after it, and the chain's totals, one per provider and unit (never
 * added together). Nothing for a session in no chain.
 */
function ChainSection({ chain }: { chain: any }) {
  if (!chain || (chain.sessions.length < 2 && chain.notices.length === 0)) return null;
  const statusOf = (id: string) => chain.sessions.find((s: any) => s.session.id === id)?.session.status;
  const step = (label: string, id: string | null) =>
    id ? (
      <span>
        {`${label}: `}
        <SessionLink id={id} status={statusOf(id)} />
      </span>
    ) : (
      <span>{`${label}: none`}</span>
    );
  return (
    <>
      <h3>Session Chain</h3>
      <p id="chain-links">
        {step("previous", chain.previous)}
        {" · "}
        {step("next", chain.next)}
        {` (session ${chain.position} of ${chain.sessions.length})`}
      </p>
      <Notes notes={chain.notices} />
      <Coverage value={chain.coverage} />
      <ul class="totals" id="chain-totals">
        {[...chain.totals, ...chain.unpriced].map((t: any) => (
          <li>{t.text}</li>
        ))}
      </ul>
    </>
  );
}
