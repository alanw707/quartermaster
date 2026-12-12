/**
 * The drawer's Proposals tab (milestone five, ticket 10): the Improvement
 * Proposals of every ended session that wait for a decision, newest session
 * first, each with a diff of the file it changes. Accept writes the file;
 * Edit opens its new text to change before accepting; Reject writes nothing.
 * Each decision is recorded in the proposing session's record by the core.
 */
import { useEffect, useState } from "preact/hooks";
import { api, post } from "../api.ts";
import { messageOf } from "../format.ts";
import { LineDiff, diffCounts } from "./diff.tsx";
import { SessionLink } from "./common.tsx";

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
  const load = () =>
    api("/api/proposals").then(
      (read) => setPending(read.proposals as Pending[]),
      (error) => setProblem(messageOf(error)),
    );
  useEffect(() => void load(), []);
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
      {pending.length === 0 ? (
        <p class="muted">No proposals wait for a decision. A retrospective proposes them when a session ends, or when you type /retro in a session.</p>
      ) : (
        <ul class="proposals">
          {pending.map((each) => (
            <ProposalItem key={`${each.sessionId} ${each.proposal.id}`} pending={each} decided={load} />
          ))}
        </ul>
      )}
    </section>
  );
}

function ProposalItem({ pending, decided }: { pending: Pending; decided: () => void }) {
  const { proposal, sessionId } = pending;
  const [editing, setEditing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const decide = async (decision: "accept" | "reject", after?: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await post(`/api/proposals/${encodeURIComponent(sessionId)}/${encodeURIComponent(proposal.id)}`, { decision, ...(after !== undefined ? { after } : {}) });
      decided();
    } catch (error) {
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
      {proposal.why && <p class="note">{proposal.why}</p>}
      {editing === undefined ? (
        <LineDiff before={before} after={proposal.after} />
      ) : (
        <textarea aria-label={`New text of ${proposal.target}`} rows={10} value={editing} onInput={(event) => setEditing(event.currentTarget.value)} />
      )}
      {problem && (
        <p class="error" role="alert">
          {problem}
        </p>
      )}
      <div class="proposal-actions">
        {editing === undefined ? (
          <>
            <button type="button" class="primary" disabled={busy} onClick={() => void decide("accept")}>
              Accept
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
            <button type="button" class="primary" disabled={busy} onClick={() => void decide("accept", editing)}>
              Accept edited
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
