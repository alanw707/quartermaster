import { useState } from "preact/hooks";
import type { OutputProfile } from "../../src/output-profile.ts";
import { api, ApiProblem } from "../api.ts";
import { count } from "../format.ts";
import { useLoad } from "./common.tsx";

export function OutputDetails({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return <details class="output-details" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Output profile</summary>
    {open && <Profile id={id} />}
  </details>;
}

function Profile({ id }: { id: string }) {
  const data = useLoad(() => api<OutputProfile>(`/api/sessions/${encodeURIComponent(id)}/output-profile`).catch(error =>
    error instanceof ApiProblem && error.status === 422 ? error.message : null));
  if (data === undefined) return <p role="status">Loading output profile…</p>;
  if (typeof data === "string") return <p role="status">{data}</p>;
  if (!data) return <p role="status">Output profile unavailable. Reopen to retry.</p>;
  const { reportedTurns, repeatedLines, reported, outputWithLocalEstimates, localTurns, chars, calls, edits, retries, tokenRenewals, failedRequests } = data;
  return <div>
    <p>This session · {reportedTurns ? `${count(reported)} reported output tokens` : "No fully reported turns"}
      {localTurns > 0 && ` + ${count(outputWithLocalEstimates)} output tokens from turns with local estimates`}</p>
    <p class="muted">Turn totals may include reasoning. A separate reasoning count is unavailable.</p>
    <p>Assistant text · {count(chars.text)} characters</p>
    <p>{count(calls)} tool {calls === 1 ? "call" : "calls"} · {count(chars.arguments)} argument characters</p>
    {calls > 0 && <ul>
      <li>Existing text in {count(edits)} {edits === 1 ? "edit" : "edits"} · {count(chars.oldText)}</li>
      <li>Replacement and write content · {count(chars.replacement)}</li>
      <li>Other arguments and JSON syntax · {count(chars.otherArguments)}</li>
    </ul>}
    {(failedRequests > 0 || retries > 0) && <p>Failed requests · {count(failedRequests)} · Retries scheduled · {count(retries)}</p>}
    {tokenRenewals > 0 && <p>Access token renewals · {count(tokenRenewals)}</p>}
    {repeatedLines > 0 && <p>{count(repeatedLines)} unchanged {repeatedLines === 1 ? "line" : "lines"} repeated at edit boundaries. Check whether shorter edits would still match uniquely.</p>}
    <p class="muted">Character counts use recorded text and reconstructed JSON, not billed tokens or savings. Thinking blocks and tool results are excluded.</p>
  </div>;
}
