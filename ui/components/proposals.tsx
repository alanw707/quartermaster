/**
 * The drawer's Proposals tab (milestone five, ticket 10): the Improvement
 * Proposals of every ended session that wait for a decision, newest session
 * first, each with a diff of the file it changes. Accept writes the file;
 * Edit opens its new text to change before accepting; Reject writes nothing.
 * Each decision is recorded in the proposing session's record by the core.
 */
import { useContext, useEffect, useState } from "preact/hooks";
import { api, post } from "../api.ts";
import { messageOf } from "../format.ts";
import { LineDiff, diffCounts } from "./diff.tsx";
import { LoadVersion, SessionLink } from "./common.tsx";

type Proposal = {
  id: string;
  by: string;
  kind: "memory_add" | "memory_update" | "memory_supersede" | "memory_remove" | "memory_conflict" | "file_edit";
  target: string;
  before?: string;
  after: string;
  memoryId?: string;
  supersedes?: { id: string; path: string };
  why?: string;
};
type Review = { token?: string; layer: string; files: { path: string; matches: boolean }[]; expires?: string; issues: string[] };
type Pending = { sessionId: string; cwd: string; model: string; endedAt: string; proposal: Proposal };

/** What a proposal does, in words. */
function title(proposal: Proposal): string {
  const file = proposal.target.split(/[\\/]/).pop();
  switch (proposal.kind) {
    case "memory_add":
      return `Add memory ${proposal.memoryId}`;
    case "memory_update":
      return `Update memory ${proposal.memoryId}`;
    case "memory_supersede":
      return `Supersede memory ${proposal.supersedes?.id} with ${proposal.memoryId}`;
    case "memory_remove":
      return `Remove memory ${proposal.memoryId}`;
    case "memory_conflict":
      return `Flag memory ${proposal.memoryId} as in conflict`;
    case "file_edit":
      return `Edit ${file}`;
  }
}

export function ProposalsPanel() {
  const [pending, setPending] = useState<Pending[]>();
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const load = () =>
    api("/api/proposals").then(
      (read) => setPending(read.proposals as Pending[]),
      (error) => setProblem(messageOf(error)),
    );
  // Read again as the session shown changes (the drawer's `LoadVersion`).
  const version = useContext(LoadVersion);
  useEffect(() => void load(), [version]);
  if (problem && !pending)
    return (
      <p class="error" role="alert">
        {problem}
      </p>
    );
  if (!pending) return null;
  return (
    <section id="proposals" aria-label="Improvement Proposals">
      {/* No heading: the drawer's tab names it (critique handoff-proposals#2). It is the one tab not about the session shown (#4). */}
      <p class="muted proposals-scope">From every ended session, not only the one shown.</p>
      {notice && <p role="status">{notice}</p>}
      {pending.length === 0 ? (
        <p class="muted">No proposals wait for a decision. A retrospective proposes them when a session ends, or when you type /retro in a session.</p>
      ) : (
        <ul class="proposals">
          {pending.map((each) => (
            <ProposalItem key={`${each.sessionId} ${each.proposal.id}`} pending={each} decided={(message) => { setNotice(message); void load(); }} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ProposalItem({ pending, decided }: { pending: Pending; decided: (message?: string) => void }) {
  const { proposal, sessionId } = pending;
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const endpoint = `/api/proposals/${encodeURIComponent(sessionId)}/${encodeURIComponent(proposal.id)}`;
  const eligible = ["memory_add", "memory_update", "memory_supersede"].includes(proposal.kind);
  const [snapshot, setSnapshot] = useState<{ text: string; review: Review }>();
  const [revision, refresh] = useState(0);
  const text = editing ?? proposal.after;
  const review = snapshot?.text === text ? snapshot.review : undefined;
  useEffect(() => {
    if (!eligible) return;
    let active = true;
    const timer = setTimeout(() => {
      post(endpoint + "/review", { after: editing }).then(
        (review) => { if (active) setSnapshot({ text, review }); },
        (error) => { if (active) setSnapshot({ text, review: { layer: "Review unavailable", files: [], issues: [messageOf(error)] } }); },
      );
    }, editing === undefined ? 0 : 350);
    return () => { active = false; clearTimeout(timer); };
  }, [endpoint, eligible, editing, text, revision]);
  const decide = async (decision: "accept" | "reject", after?: string, verificationToken?: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      const result = await post(endpoint, { decision, after, verificationToken });
      decided(result.decision.verification === "failed" ? "Saved, but local verification failed. Retry in Memory." :
        result.decision.verification === "verified" ? "Memory accepted and verified locally." :
        eligible && decision === "accept" ? "Approved only. Memory Integrity requires verification before automatic use." : undefined);
    } catch (error) {
      if (verificationToken) { setSnapshot(undefined); refresh(revision + 1); }
      setProblem(messageOf(error));
      setBusy(false);
    }
  };
  const before = proposal.before ?? "";
  const name = title(proposal);
  return (
    <li class="proposal" aria-label={name}>
      <div class="proposal-head">
        <strong>{name}</strong> <span class="source">{proposal.by}</span> <span class="counts">{diffCounts(before, proposal.after)}</span>
      </div>
      <p class="facts">
        {proposal.target} · from <SessionLink id={sessionId} />
      </p>
      {proposal.why && <p class="note">Proposed rationale: {proposal.why}</p>}
      {eligible && <div class="facts" aria-live="polite">
        {!review ? "Checking evidence…" : <>
          <strong>{review.layer} memory</strong>{review.expires && ` · expires ${review.expires}`}
          {review.files.length === 0 && " · No file evidence — check the source session."}
          {review.files.map(file => <div key={file.path}>{file.path} · {file.matches ? "hash matches" : "not confirmed"}</div>)}
          {review.issues.map(issue => <div class="error" key={issue}>{issue}</div>)}
        </>}
      </div>}
      {editing === undefined ? (
        <LineDiff before={before} after={proposal.after} />
      ) : (
        <textarea aria-label={`New text of ${proposal.target}`} rows={10} disabled={busy} value={editing} onInput={(event) => setEditing(event.currentTarget.value)} />
      )}
      {problem && (
        <p class="error" role="alert">
          {problem}
        </p>
      )}
      <div class="proposal-actions">
        {eligible && <button type="button" class="primary" disabled={busy || !review?.token} onClick={() => review?.token && void decide("accept", editing, review.token)}>Accept &amp; Verify</button>}
        {editing === undefined ? (
          <>
            <button type="button" class={eligible ? undefined : "primary"} disabled={busy} onClick={() => void decide("accept")}>
              {eligible ? "Accept only" : "Accept"}
            </button>
            {proposal.kind !== "memory_remove" && (
              <button type="button" disabled={busy} onClick={() => setEditing(proposal.after)}>
                Edit
              </button>
            )}
            <button type="button" class="danger" disabled={busy} onClick={() => void decide("reject")}>
              Reject
            </button>
          </>
        ) : (
          <>
            <button type="button" class={eligible ? undefined : "primary"} disabled={busy} onClick={() => void decide("accept", editing)}>
              {eligible ? "Accept only" : "Accept edited"}
            </button>
            <button type="button" disabled={busy} onClick={() => setEditing(undefined)}>
              Cancel
            </button>
          </>
        )}
      </div>
    </li>
  );
}
