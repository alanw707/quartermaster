/**
 * The drawer's Changes tab (milestone eight, ticket 06; ADR-0021): the
 * session's turns with the files each changed, every file's hunks, and
 * "Restore file" and "Restore turn". A restore is previewed first, file by
 * file: the resulting diff, or the conflict (what the change did, the file
 * now), or why it is skipped. Only the files that apply are written, after
 * the confirm; a conflicting file is left as it is.
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { LoadVersion } from "./common.tsx";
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
import { takeFocus } from "../state/drawer.ts";
import { openSessions } from "../state/sessions.ts";
import { diffCounts, LineDiff } from "./diff.tsx";
import { PullSection } from "./pull.tsx";

const path = (id: string, rest: string) => `/api/sessions/${encodeURIComponent(id)}/${rest}`;

export function ChangesPanel({ id }: { id: string }) {
  const [view, setView] = useState<ChangesView>();
  const [loads, setLoads] = useState(0);
  const [problem, setProblem] = useState<string>();
  const [preview, setPreview] = useState<PlanView>();
  // Read again as the session changes, the list shown meanwhile.
  const version = useContext(LoadVersion);
  const list = useRef<HTMLDivElement>(null);
  const returnTo = useRef<PlanView | undefined>(undefined);
  // A check's evidence (#110): the turn to mark, and whether to open its restore preview once the list is in.
  const [focus] = useState(() => takeFocus("changes"));
  const restoreAsked = useRef(focus?.restore === true);

  // The preview replaces the list, so the original button no longer exists.
  useLayoutEffect(() => {
    const scope = returnTo.current;
    if (preview || !scope) return;
    returnTo.current = undefined;
    const turn = list.current?.querySelector(`.changes-turn[data-turn="${scope.turn}"]`);
    const target = scope.file === undefined
      ? turn?.querySelector<HTMLButtonElement>(".changes-turn-head button")
      : [...(turn?.querySelectorAll<HTMLElement>(".changes-file") ?? [])]
          .find(row => row.dataset.path === scope.file)?.querySelector("button");
    (target ?? document.getElementById("analysis-view"))?.focus();
  }, [preview]);

  useEffect(() => {
    let current = true;
    (api(path(id, "changes")) as Promise<ChangesView>).then(
      (loaded) => current && setView(loaded),
      (error) => current && setProblem(messageOf(error)),
    );
    return () => {
      current = false;
    };
  }, [id, loads, version]);

  const planning = useRef(false);
  const plan = async (scope: { turn: number; file?: string }) => {
    if (planning.current) return;
    planning.current = true;
    setProblem(undefined);
    try {
      setPreview((await post(path(id, "restore/plan"), scope)) as PlanView);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      planning.current = false;
    }
  };

  useEffect(() => {
    if (!view || !focus || !restoreAsked.current) return;
    restoreAsked.current = false;
    if (view.turns.some((turn) => turn.turn === focus.turn)) void plan({ turn: focus.turn });
  }, [view]);

  useLayoutEffect(() => {
    if (!view || preview || focus === undefined) return;
    list.current?.querySelector(`.changes-turn[data-turn="${focus.turn}"]`)?.scrollIntoView({ block: "start" });
  }, [view !== undefined, preview]);

  if (problem && !view)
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
        cancel={() => {
          returnTo.current = preview;
          setPreview(undefined);
        }}
        done={() => {
          openSessions.peek().get(id)?.loadVerdict(0);
          setPreview(undefined);
          setLoads((n) => n + 1);
        }}
      />
    );
  return (
    <div class="changes" ref={list}>
      {view.git && <PullSection id={id} />}
      {problem && <p class="error" role="alert">{problem}</p>}
      {!view.git && <p class="muted changes-note">Shell changes are not tracked here (not a git repository).</p>}
      {view.restores.map((restore) => (
        <p class="muted changes-restored">{restoreLine(restore)}</p>
      ))}
      {view.reviews?.map(({ turn, note, files }) => (
        <section class="changes-turn shell-review" aria-label="Interrupted shell">
          <h3>Interrupted shell · Turn {turn}</h3>
          <p class="changes-note">{note}</p>
          {files.map(file => <ChangedFileView file={file} />)}
        </section>
      ))}
      {!view.reviews?.length && view.turns.length === 0 && <p class="muted">No file changes in this session yet.</p>}
      {view.turns.map(({ turn, files }) => (
        <section class="changes-turn" data-turn={turn} aria-label={`Turn ${turn}`} aria-current={focus?.turn === turn ? "true" : undefined}>
          <div class="changes-turn-head">
            <h3>Turn {turn}</h3>
            {files.some(file => !file.beforeUnavailable) && (
              <button type="button" aria-label={`Restore turn ${turn}`} onClick={() => void plan({ turn })}>
                Restore turn
              </button>
            )}
          </div>
          {files.map((file) => (
            file.beforeUnavailable
              ? <ChangedFileView file={file} />
              : <ChangedFileView file={file} restore={() => void plan({ turn, file: file.path })} />
          ))}
        </section>
      ))}
    </div>
  );
}

export function ChangedFileView({ file, restore }: { file: ChangedFile; restore?: () => void }) {
  const shown = file.beforeText !== undefined && file.afterText !== undefined;
  return (
    <div class="changes-file" data-path={file.path}>
      <div class="changes-file-head">
        <code>{file.path}</code>
        <span class="muted">{restore ? changeWords(file) : "Review only"}</span>
        {shown && <span class="muted counts">{diffCounts(file.beforeText ?? "", file.afterText ?? "")}</span>}
        {restore && <button type="button" aria-label={`Restore file ${file.path}`} onClick={restore}>Restore file</button>}
      </div>
      {shown ? <LineDiff before={file.beforeText ?? ""} after={file.afterText ?? ""} numbered /> : <p class="muted">{file.note}</p>}
    </div>
  );
}

export function RestorePreview({ id, plan, cancel, done }: { id: string; plan: PlanView; cancel: () => void; done: (result: import("../state/changes.ts").RestoreDone) => void }) {
  const [problem, setProblem] = useState<string>();
  const [writing, setWriting] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus();
  }, []);
  const busy = openSessions.value.get(id)?.busy.value ?? false;
  const [partialFiles, setPartialFiles] = useState<string[]>([]);
  const openEditor = async (file: string) => {
    setProblem(undefined);
    try {
      await post(path(id, "restore/editor"), { planToken: plan.planToken, file });
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const canSelect = plan.files.some(file => file.result === "conflict" && file.partial);
  const applying = partialFiles.length > 0 || plan.files.some((file) => file.result === "applied");
  const submitting = useRef(false);
  const confirm = async () => {
    if (submitting.current) return;
    submitting.current = true;
    // Keep focus in the review when disabling the confirm button.
    heading.current?.focus({ preventScroll: true });
    setWriting(true);
    setProblem(undefined);
    try {
      const result = await post(path(id, "restore"), { planToken: plan.planToken, partialFiles });
      if (heading.current?.parentElement?.contains(document.activeElement)) document.getElementById("analysis-view")?.focus();
      done(result as import("../state/changes.ts").RestoreDone);
    } catch (error) {
      setProblem(messageOf(error));
      submitting.current = false;
      setWriting(false);
    }
  };
  return (
    <section class="restore-preview" aria-label="Restore preview" onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (!submitting.current) cancel();
    }}>
      <h3 ref={heading} tabIndex={-1}>Restore {restoreScope(plan)}</h3>
      <p class="muted">Nothing is written until you confirm. Conflicting lines stay untouched.{canSelect && " Select matching changes to include them."}</p>
      {plan.files.map((file) => (
        <PlannedFileView key={file.path} file={file} writing={writing}
          selected={partialFiles.includes(file.path)}
          toggle={checked => setPartialFiles(files => checked ? [...files, file.path] : files.filter(path => path !== file.path))}
          openEditor={() => void openEditor(file.path)} />
      ))}
      {problem && (
        <p class="error" role="alert">
          {problem}
        </p>
      )}
      {!applying && !canSelect && <p class="muted">Nothing here can be restored.</p>}
      <div class="restore-actions">
        {(applying || canSelect) && (
          <button type="button" class="primary" disabled={!applying || writing || busy} title={busy ? "Available when the turn ends" : undefined} onClick={() => void confirm()}>
            {applying ? confirmLabel(plan.files, partialFiles.length) : "Select changes to restore"}
          </button>
        )}
        <button type="button" disabled={writing} onClick={cancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

function HunkDiff({ patch }: { patch: string }) {
  return (
    <table class="diff">
      <tbody>
        {hunkRows(patch).map(row => row.kind === "head" ? (
          <tr class="fold"><td colSpan={2}>{row.text}</td></tr>
        ) : (
          <tr class={row.kind}>
            <td class="mark">{row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}</td>
            <td class="code">{row.text}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PlannedFileView({ file, selected, toggle, openEditor, writing }: {
  file: PlannedFile;
  selected: boolean;
  toggle: (checked: boolean) => void;
  openEditor: () => void;
  writing: boolean;
}) {
  return (
    <div class={`changes-file planned ${file.result}`} data-path={file.path} data-result={file.result}>
      <div class="changes-file-head">
        <code>{file.path}</code>
        <span class={file.result === "applied" ? "muted" : "warn"}>
          {selected ? "Only the matching changes below will be restored." : plannedWords(file)}
        </span>
        {file.result === "conflict" && file.current !== null &&
          <button type="button" disabled={writing} onClick={openEditor}>Open in editor</button>}
      </div>
      {file.result === "applied" && <LineDiff before={file.now ?? ""} after={file.content ?? ""} numbered />}
      {file.result === "conflict" && file.conflicts.map(hunk => (
        <div class="conflict-hunk">
          <p class="muted">What the change did</p>
          <HunkDiff patch={hunk.changeDid} />
          <p class="muted">The file there now</p>
          <pre class="file-now">{hunk.fileNow === "" ? "(no file)" : hunk.fileNow}</pre>
        </div>
      ))}
      {file.result === "conflict" && file.partial && (
        <div class="restore-matching">
          <label>
            <input type="checkbox" disabled={writing} checked={selected}
              onChange={event => toggle(event.currentTarget.checked)} />
            Restore matching changes only
          </label>
          <HunkDiff patch={file.partial.diff.split("\n").slice(2).join("\n")} />
        </div>
      )}
    </div>
  );
}
