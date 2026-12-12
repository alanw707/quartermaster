/**
 * The drawer's Changes tab (milestone eight, ticket 06; ADR-0021): the
 * session's turns with the files each changed, every file's hunks, and
 * "Restore file" and "Restore turn". A restore is previewed first, file by
 * file: the resulting diff, or the conflict (what the change did, the file
 * now), or why it is skipped. Only the files that apply are written, after
 * the confirm; a conflicting file is left as it is.
 */
import { useEffect, useState } from "preact/hooks";
import { api, post } from "../api.ts";
import { messageOf } from "../format.ts";
import {
  changeWords,
  confirmLabel,
  hunkRows,
  plannedWords,
  restoreLine,
  restoreScope,
  type ChangedFile,
  type ChangesView,
  type PlannedFile,
  type PlanView,
} from "../state/changes.ts";
import { openSessions } from "../state/sessions.ts";
import { diffCounts, LineDiff } from "./diff.tsx";

const path = (id: string, rest: string) => `/api/sessions/${encodeURIComponent(id)}/${rest}`;

export function ChangesPanel({ id }: { id: string }) {
  const [view, setView] = useState<ChangesView>();
  const [loads, setLoads] = useState(0);
  const [problem, setProblem] = useState<string>();
  const [preview, setPreview] = useState<PlanView>();

  useEffect(() => {
    let current = true;
    (api(path(id, "changes")) as Promise<ChangesView>).then(
      (loaded) => current && setView(loaded),
      (error) => current && setProblem(messageOf(error)),
    );
    return () => {
      current = false;
    };
  }, [id, loads]);

  const plan = async (scope: { turn: number; file?: string }) => {
    setProblem(undefined);
    try {
      setPreview((await post(path(id, "restore/plan"), scope)) as PlanView);
    } catch (error) {
      setProblem(messageOf(error));
    }
  };

  if (problem && !preview)
    return (
      <p class="error" role="alert">
        {problem}
      </p>
    );
  if (!view) return null;
  if (preview)
    return (
      <RestorePreview
        id={id}
        plan={preview}
        cancel={() => setPreview(undefined)}
        done={() => {
          setPreview(undefined);
          setLoads((n) => n + 1);
        }}
      />
    );
  return (
    <div class="changes">
      {!view.git && <p class="muted changes-note">Shell changes are not tracked here (not a git repository).</p>}
      {view.restores.map((restore) => (
        <p class="muted changes-restored">{restoreLine(restore)}</p>
      ))}
      {view.turns.length === 0 && <p class="muted">No file changes in this session yet.</p>}
      {view.turns.map(({ turn, files }) => (
        <section class="changes-turn" data-turn={turn} aria-label={`Turn ${turn}`}>
          <div class="changes-turn-head">
            <h3>Turn {turn}</h3>
            <button type="button" onClick={() => void plan({ turn })}>
              Restore turn
            </button>
          </div>
          {files.map((file) => (
            <ChangedFileView file={file} restore={() => void plan({ turn, file: file.path })} />
          ))}
        </section>
      ))}
    </div>
  );
}

function ChangedFileView({ file, restore }: { file: ChangedFile; restore: () => void }) {
  const shown = file.beforeText !== undefined && file.afterText !== undefined;
  return (
    <div class="changes-file" data-path={file.path}>
      <div class="changes-file-head">
        <code>{file.path}</code>
        <span class="muted">{changeWords(file)}</span>
        {shown && <span class="muted counts">{diffCounts(file.beforeText ?? "", file.afterText ?? "")}</span>}
        <button type="button" onClick={restore}>
          Restore file
        </button>
      </div>
      {shown ? <LineDiff before={file.beforeText ?? ""} after={file.afterText ?? ""} numbered /> : <p class="muted">{file.note}</p>}
    </div>
  );
}

function RestorePreview({ id, plan, cancel, done }: { id: string; plan: PlanView; cancel: () => void; done: () => void }) {
  const [problem, setProblem] = useState<string>();
  const [writing, setWriting] = useState(false);
  const busy = openSessions.value.get(id)?.busy.value ?? false;
  const applying = plan.files.some((file) => file.result === "applied");
  const confirm = async () => {
    setWriting(true);
    setProblem(undefined);
    try {
      await post(path(id, "restore"), { planToken: plan.planToken });
      done();
    } catch (error) {
      setProblem(messageOf(error));
      setWriting(false);
    }
  };
  return (
    <section class="restore-preview" aria-label="Restore preview">
      <h3>Restore {restoreScope(plan)}</h3>
      <p class="muted">Nothing is written until you confirm. Files in conflict are left as they are.</p>
      {plan.files.map((file) => (
        <PlannedFileView file={file} />
      ))}
      {problem && (
        <p class="error" role="alert">
          {problem}
        </p>
      )}
      {!applying && <p class="muted">Nothing here can be restored.</p>}
      <div class="restore-actions">
        {applying && (
          <button type="button" class="primary" disabled={writing || busy} title={busy ? "Available when the turn ends" : undefined} onClick={() => void confirm()}>
            {confirmLabel(plan.files)}
          </button>
        )}
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

function PlannedFileView({ file }: { file: PlannedFile }) {
  return (
    <div class={`changes-file planned ${file.result}`} data-path={file.path} data-result={file.result}>
      <div class="changes-file-head">
        <code>{file.path}</code>
        <span class={file.result === "applied" ? "muted" : "warn"}>{plannedWords(file)}</span>
      </div>
      {file.result === "applied" && <LineDiff before={file.now ?? ""} after={file.content ?? ""} numbered />}
      {file.result === "conflict" &&
        file.conflicts.map((hunk) => (
          <div class="conflict-hunk">
            <p class="muted">What the change did</p>
            <table class="diff">
              <tbody>
                {hunkRows(hunk.changeDid).map((row) =>
                  row.kind === "head" ? (
                    <tr class="fold">
                      <td colSpan={2}>{row.text}</td>
                    </tr>
                  ) : (
                    <tr class={row.kind}>
                      <td class="mark">{row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}</td>
                      <td class="code">{row.text}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
            <p class="muted">The file there now</p>
            <pre class="file-now">{hunk.fileNow === "" ? "(no file)" : hunk.fileNow}</pre>
          </div>
        ))}
    </div>
  );
}
