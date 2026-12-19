import { BrowserEvidence, CheckEvidence } from "./evidence.tsx";
/**
 * Verification in the app (milestone nine, ticket 05): the footer's Verification line, the
 * "Not verified" mark under a turn's final reply, and the drawer's Checks tab, with each
 * check's verdict, command, how long it took, its output folded, and its baseline beside it.
 * The verdict is the core's (`GET /api/sessions/:id/verdict`); an open session keeps it up
 * to date from its stream (state/sessions.ts).
 */
import { useContext, useEffect, useState } from "preact/hooks";
import { LoadVersion } from "./common.tsx";
import { api } from "../api.ts";
import { messageOf } from "../format.ts";
import { resultWords, took } from "../../src/checks/words.ts";
import { drawerOpen, drawerTab, showTurn } from "../state/drawer.ts";
import { openSessions, type LiveSession } from "../state/sessions.ts";
import { notVerifiedWords, unverifiedByCall, verificationLine, type CheckRunView, type CheckView, type VerdictView } from "../state/verification.ts";
import type { TurnMark } from "./turns.tsx";

const path = (id: string, rest: string) => `/api/sessions/${encodeURIComponent(id)}/${rest}`;

/** Open the drawer at Checks. */
export function openChecks(): void {
  drawerTab.value = "checks";
  drawerOpen.value = true;
}

/**
 * The footer's one quiet line: "Verified", "2 of 3 checks pass · tests failed (new)", "Checks stale".
 * Opens Checks. Beside it, while the session runs, Verify (/verify): it lives here, not in the head,
 * so it shows only for a session with checks, and the head's actions stay narrow enough for the
 * head line to keep the Exchange's column.
 */
export function VerificationFoot({ view, session }: { view: VerdictView | undefined; session?: LiveSession }) {
  const line = view && verificationLine(view);
  if (!line) return null;
  // While the session is active, VerificationFoot shows only the verdict line to keep the composer footer quiet.
  return (
    <div class="verification-group">
      <button type="button" class={`verification-line ${line.state}`} title="The checks' verdict on the files now. Opens Checks." onClick={openChecks}>
        {line.words}
      </button>
    </div>
  );
}

/** The "Not verified" mark for a finished turn whose changes are not verified; undefined when no turn needs one. */
export function notVerifiedMark(view: VerdictView | undefined): TurnMark | undefined {
  const byCall = unverifiedByCall(view);
  if (byCall.size === 0) return undefined;
  return (rows) => {
    const turn = rows.map((row) => (row.callId === undefined ? undefined : byCall.get(row.callId))).find((found) => found !== undefined);
    if (!turn) return null;
    return (
      <p class="not-verified" role="note">
        <button type="button" class="link" title="This turn changed files, and the checks do not say they work. Opens Checks." onClick={openChecks}>
          {notVerifiedWords(turn)}
        </button>
      </p>
    );
  };
}

/** The drawer's Checks tab: an open session's verdict as its stream keeps it, else the record's. */
export function ChecksPanel({ id }: { id: string }) {
  const open = openSessions.value.get(id);
  const live = open?.verdict.value;
  const [loaded, setLoaded] = useState<VerdictView>();
  const [problem, setProblem] = useState<string>();
  // Read again as the session changes (the drawer's `LoadVersion`).
  const version = useContext(LoadVersion);
  useEffect(() => {
    if (open) {
      open.loadVerdict(0);
      return;
    }
    let current = true;
    api<VerdictView>(path(id, "verdict")).then(
      (view) => current && setLoaded(view),
      (error) => current && setProblem(messageOf(error)),
    );
    return () => {
      current = false;
    };
  }, [id, open, version]);
  if (problem)
    return (
      <p class="error" role="alert">
        {problem}
      </p>
    );
  const view = live ?? loaded;
  if (!view) return null;
  const running = open?.running === true;
  const busy = open?.busy.value === true;
  return (
    <div class="checks-panel">
      {(view.changed || view.checks.length > 0) && <section class="review-outcome" aria-label="Session outcome">
        <strong>{view.changed ? "Files changed" : "No recorded file changes"}</strong>
        <span>{verificationLine(view)?.words ?? "No configured checks"}</span>
        {view.changed && <button type="button" onClick={() => drawerTab.value = "changes"}>Review changes</button>}
        <button type="button" onClick={() => drawerTab.value = "usage"}>Review usage</button>
      </section>}
      {view.evidence?.map((action,i)=><BrowserEvidence id={id} key={action.toolCallId ?? i} action={action} />)}
      {view.checks.length === 0 ? (
        <p class="muted">No checks in this session. Name them under "checks" in .quartermaster/config.json, and sessions started after run them.</p>
      ) : (
        <p class={`checks-verdict ${view.verified ? "verified" : "not-verified"}`}>{view.verified ? "Verified" : `Not verified: ${view.whyNot.join("; ")}`}</p>
      )}
      {view.checks.length > 0 && (
        <p class="muted">Checks cover the recorded file changes and Git revision. Rerun after editing outside Quartermaster.</p>
      )}
      {running && view.checks.length > 0 && (
        <p>
          <button type="button" disabled={busy} title={busy ? "Available when the turn ends" : "Run the checks on the files now"} onClick={() => void open!.verify()}>
            Run checks
          </button>
        </p>
      )}
      {view.checks.length > 0 && (
        <ul class="checks-list" aria-label="Checks">
          {view.checks.map((check) => (
            <CheckRow key={check.name} id={id} check={check} changed={view.changed} />
          ))}
        </ul>
      )}
    </div>
  );
}

function CheckRow({ id, check, changed }: { id: string; check: CheckView; changed: boolean }) {
  const { latest, baseline, changesTurn: turn } = check;
  // A stale result ran on earlier files: told as such, never as the files' result now (#110).
  const stale = check.outcome === "stale";
  return (
    <li class={`check-row ${check.outcome}`} data-check={check.name}>
      <div class="check-head">
        <span class="check-name">{check.name}</span>
        <span class="check-outcome">{check.outcomeWords}</span>
        {!check.required && <span class="muted">optional</span>}
        {latest && !latest.skipped && <span class="check-took muted">{took(latest.durationMs)}</span>}
      </div>
      <code class="check-command">{check.command}</code>
      <p class="check-baseline muted">{baseline ? `Baseline: ${resultWords(baseline)}${baseline === latest || sameRun(baseline, latest) ? " (the latest run)" : ""}` : "No baseline"}</p>
      {stale && latest && (
        <p class="check-stale">
          {`Last run on earlier files: ${resultWords(latest)}. ${turn !== undefined ? `Turn ${turn} changed files since` : "The files or HEAD changed since"}; run the checks again for a current result.`}
        </p>
      )}
      {check.outcome !== "pass" && <div class="review-outcome" role="group" aria-label={`Evidence for ${check.name}`}>
        {turn !== undefined ? (
          <>
            <button type="button" class="link" title={`The files turn ${turn} changed`} onClick={() => showTurn({ tab: "changes", turn })}>
              Diff of turn {turn}
            </button>
            <button type="button" class="link" title={`What restoring turn ${turn} would write; nothing is written until you confirm`}
              onClick={() => showTurn({ tab: "changes", turn, restore: true })}>
              Restore preview of turn {turn}
            </button>
            <button type="button" class="link" title={`The provider requests of turn ${turn}, with their tokens`} onClick={() => showTurn({ tab: "inspector", turn })}>
              Requests of turn {turn}
            </button>
          </>
        ) : changed && <button type="button" class="link" onClick={() => drawerTab.value = "changes"}>
          Session diffs and restore previews
        </button>}
        <button type="button" class="link" onClick={() => drawerTab.value = "usage"}>Session cost and usage</button>
      </div>}
      {latest?.visual && <CheckEvidence id={id} visual={latest.visual} />}
      {latest?.outputRef && <FoldedOutput id={id} run={latest} label={stale ? "Output from earlier files" : "Output"} />}
      {baseline?.outputRef && !sameRun(baseline, latest) && <FoldedOutput id={id} run={baseline} label="Baseline output" />}
    </li>
  );
}

const sameRun = (a: CheckRunView | undefined, b: CheckRunView | undefined) => a !== undefined && b !== undefined && a.time === b.time && a.outputRef === b.outputRef;

/** A run's whole output, folded; loaded from the session's Output Store the first time it is opened. */
function FoldedOutput({ id, run, label }: { id: string; run: CheckRunView; label: string }) {
  const [output, setOutput] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const load = () => {
    if (output !== undefined || problem !== undefined) return;
    api<{ output: string }>(path(id, `check-output/${run.outputRef}`)).then(
      (body) => setOutput(body.output),
      (error) => setProblem(messageOf(error)),
    );
  };
  return (
    <details class="check-output" onToggle={(event) => event.currentTarget.open && load()}>
      <summary>{label}</summary>
      {problem ? <p class="error">{problem}</p> : <pre>{output === undefined ? (run.tail ?? "") : output || "(no output)"}</pre>}
    </details>
  );
}
