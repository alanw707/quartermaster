import { useRef, useState } from "preact/hooks";
import { post } from "../api.ts";
import { messageOf } from "../format.ts";
import { matchesJob, type JobIntent } from "../state/job-intent.ts";

type Target = { owner: string; worker: string } | { owner: string; command: number; startedAt: number };
export type ChatJob = { key: string; title: string; project: string; step: string; target: Target };
export type Selection = JobIntent & { choices: ChatJob[] };

export function ChatJobs({
  selection,
  live,
  disconnected,
  close,
  choose,
}: {
  selection: Selection;
  live: ChatJob[];
  disconnected: boolean;
  close: () => void;
  choose: (next: Selection) => void;
}) {
  const pending = useRef(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ChatJob>();
  const current = new Map(live.map((job) => [job.key, job]));
  const { kind, query } = selection;
  const choices = kind === "manage" && !query ? live : selection.choices;
  const [draft, setDraft] = useState(selection.message ?? "");
  const messaging = kind === "message";
  async function send(job: ChatJob) {
    if (pending.current || result || disconnected || !current.has(job.key)) return;
    pending.current = true;
    setSending(true);
    setError("");
    try {
      const target = job.target;
      const base = "/api/sessions/" + encodeURIComponent(target.owner);
      if ("worker" in target) {
        const path = base + "/workers/" + encodeURIComponent(target.worker);
        if (messaging) await post(path + "/messages", { text: draft.trim() });
        else await post(path + "/cancel", {});
      } else {
        await post(base + "/jobs/" + target.command + "/stop", { startedAt: target.startedAt });
      }
      setResult(job);
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      pending.current = false;
      setSending(false);
    }
  }
  return (
    <section class="cc-answer cc-control" aria-label="Manage jobs">
      <header>
        <strong>{kind === "manage" ? choices.length ? "Active jobs" : "Jobs" : messaging ? "Send to one worker" : "Stop one job"}</strong>
        <button type="button" class="cc-report-link" disabled={sending} onClick={close}>
          Dismiss
        </button>
      </header>
      {disconnected ? (
        <p role="status">Reconnecting. Job controls are paused.</p>
      ) : result ? (
        <p role="status">
          {messaging ? "Message queued" : current.has(result.key) ? "Stop requested" : "No longer running"} ·{" "}
          {result.title}
        </p>
      ) : (
        <>
          {messaging && (
            <textarea
              aria-label="Worker message"
              value={draft}
              rows={2}
              disabled={sending}
              placeholder="Give this worker a new direction"
              onInput={(e) => setDraft(e.currentTarget.value)}
            />
          )}
          {!choices.length ? (
            <p role="status">
              {query ? "No active match for “" + query + "”." : selection.choices.length ? "No longer running · No active jobs remain." : "No controllable jobs are running."}
            </p>
          ) : (
            kind !== "manage" && (
              <p>
                {choices.length > 1 ? "Choose one job. " : ""}
                {messaging
                  ? "Only this worker receives the message."
                  : "Other jobs continue. File changes are kept."}
              </p>
            )
          )}
          {choices.map((job, index) => {
            const row = current.get(job.key);
            return (
              <div class="cc-control-row" role="group" aria-label={job.title} key={job.key}>
                <div>
                  <strong>
                    {choices.length > 1 ? index + 1 + ". " : ""}
                    {job.title}
                  </strong>
                  <small>
                    {job.project} · {row?.step ?? "No longer running"}
                  </small>
                </div>
                {row && kind === "manage" && "worker" in job.target && (
                  <button
                    type="button"
                    class="cc-report-link"
                    aria-description={job.title}
                    onClick={() => choose({ kind: "message", query: "", choices: [job] })}
                  >
                    Message
                  </button>
                )}
                {row && (
                  <button
                    type="button"
                    class="cc-report-link"
                    disabled={sending || (messaging && !draft.trim())}
                    aria-description={job.title}
                    onClick={() =>
                      kind === "manage" ? choose({ kind: "stop", query: "", choices: [job] }) : void send(job)
                    }
                  >
                    {kind === "manage" ? "Stop…" : messaging ? "Send message" : "Stop job"}
                  </button>
                )}
              </div>
            );
          })}
          {error && <p role="alert">{error}</p>}
          {kind !== "manage" && !messaging && live.length > 0 && (
            <button
              type="button"
              disabled={sending}
              class="cc-report-link"
              onClick={() => choose({ kind: "manage", query: "", choices: live })}
            >
              Show all active jobs
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function selectJobs(intent: JobIntent, jobs: ChatJob[]): Selection {
  return {
    ...intent,
    choices: jobs.filter(
      (job) => (!intent.message || "worker" in job.target) && matchesJob(intent.query, job.title, job.project),
    ),
  };
}
