/**
 * The branch's pull request (ADR-0036): one quiet button in the session's footer, and its section at the
 * top of the Changes tab, where it is opened, added to, and its failing checks handed to the model.
 * Nothing is committed, pushed or sent but on a click.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { post, api } from "../api.ts";
import { messageOf } from "../format.ts";
import { openExternal } from "../state/preview.ts";
import { nextLook, pullWords } from "../state/pull-words.ts";
import { loadPull, pullAsked, pullPath, pulls, showPull, type PullForm } from "../state/pulls.ts";
import { openSessions, type LiveSession } from "../state/sessions.ts";

/** Kept up to date only while the session is the one shown and the window is in view. */
export function PullFoot({ session }: { session: LiveSession }) {
  const { id } = session;
  const busy = session.busy.value;
  const view = pulls.value.get(id);
  useEffect(() => {
    if (!busy) void loadPull(id);
  }, [id, busy]);
  useEffect(() => {
    const wait = nextLook(view);
    const look = () => { if (!document.hidden) void loadPull(id); };
    const timer = wait === undefined ? undefined : setInterval(look, wait);
    addEventListener("focus", look);
    return () => {
      clearInterval(timer);
      removeEventListener("focus", look);
    };
  }, [id, nextLook(view)]);
  if (!view?.github) return null;
  const now = pullWords(view);
  if (!now && (busy || !session.verdict.value?.changed)) return null;
  return (
    <button type="button" class={`verification-line pull-line${now?.failing ? " failing" : ""}`} title="Opens Changes" onClick={() => showPull(id)}>
      {now ? [`PR #${view.pull!.number}`, now.next].filter(Boolean).join(" · ") : "Open pull request"}
    </button>
  );
}

function External({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} title={href} onClick={(event) => {
      event.preventDefault();
      event.stopPropagation();
      void openExternal(href);
    }}>
      {children}
    </a>
  );
}

export function PullSection({ id }: { id: string }) {
  const view = pulls.value.get(id);
  const session = openSessions.value.get(id);
  const busy = session?.busy.value ?? false;
  const [form, setForm] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string>();
  useEffect(() => void loadPull(id), [id]);
  const asked = pullAsked.value === id;
  useEffect(() => {
    if (!asked) return;
    pullAsked.value = undefined;
    setForm(true);
  }, [asked]);
  if (!view?.github) return null;
  const pull = view.pull;
  const open = pull?.state === "open";
  const now = pullWords(view);
  const failed = pull?.checks.filter((check) => check.state === "failed") ?? [];
  const fix = async () => {
    setWorking(true);
    setProblem(undefined);
    try {
      const { text } = await post(pullPath(id, "/failures"), {});
      await session!.askModel(text);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setWorking(false);
    }
  };
  return (
    <section class="pull" aria-label="Pull request">
      {pull && (
        <p class="pull-head">
          <External href={pull.url}>{`#${pull.number} ${pull.title}`}</External>
          <span class={now?.failing ? "failing" : "muted"}>{now?.words}</span>
        </p>
      )}
      {open && failed.length > 0 && (
        <ul aria-label="Failing checks">
          {failed.map((check) => <li key={check.name}>{check.url ? <External href={check.url}>{check.name}</External> : check.name}</li>)}
        </ul>
      )}
      {problem && <p class="error" role="alert">{problem}</p>}
      {form ? (
        <Form key={open ? "push" : "open"} id={id} open={open} busy={busy} close={() => setForm(false)} />
      ) : (
        <div class="pull-actions">
          {open && failed.length > 0 && session?.running && (
            <button type="button" disabled={busy || working} title={busy ? "Available when the turn ends" : "Sends the failing part of each log to the model"} onClick={() => void fix()}>
              {failed.length === 1 ? "Fix the failing check" : "Fix the failing checks"}
            </button>
          )}
          <button type="button" onClick={() => setForm(true)}>{open ? "Push changes" : "Open pull request"}</button>
        </div>
      )}
    </section>
  );
}

/** What to commit, and the words that go with it: for a new pull request, or (`open`) one that is there. */
function Form({ id, open, busy, close }: { id: string; open: boolean; busy: boolean; close: () => void }) {
  const [contents, setContents] = useState<PullForm>();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<string>();
  const [sending, setSending] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  // Read when no turn runs: what it writes is then all there.
  useEffect(() => {
    if (busy || contents) return;
    let current = true;
    api<PullForm>(pullPath(id, "/contents")).then((loaded) => {
      if (!current) return;
      setContents(loaded);
      // A new commit to an open pull request is about something else than the session's first message.
      setTitle(open ? "" : loaded.title);
      setBody(loaded.body);
      setPicked(new Set(loaded.files.filter((file) => file.mine).map((file) => file.path)));
    }, (error) => current && setProblem(messageOf(error)));
    return () => { current = false; };
  }, [id, busy]);
  useLayoutEffect(() => first.current?.focus(), [contents !== undefined]);
  const submit = async (event: Event) => {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    setProblem(undefined);
    try {
      const files = [...picked];
      await post(pullPath(id, open ? "/push" : ""), open ? { message: title, files } : { title, body, files, draft });
      await loadPull(id);
      close();
    } catch (error) {
      setProblem(messageOf(error));
      setSending(false);
      // A push that failed may have committed already: what is left is read again.
      void api<PullForm>(pullPath(id, "/contents")).then((now) => {
        setContents(now);
        setPicked((was) => new Set(now.files.map((file) => file.path).filter((path) => was.has(path))));
      }, () => {});
    }
  };
  if (!contents)
    return (
      <>
        <p class={problem ? "error" : "muted"} role={problem ? "alert" : "status"}>{problem ?? (busy ? "Available when the turn ends." : "Reading the changes…")}</p>
        <div class="pull-actions"><button type="button" onClick={close}>Cancel</button></div>
      </>
    );
  const { files, commits } = contents;
  const nothing = !files.length && !commits;
  const commitsOnly = open && picked.size === 0;
  return (
    <form onSubmit={submit}>
      {!commitsOnly && (
        <label>{open ? "What changed" : "Title"}
          <input ref={first} type="text" required maxLength={250} value={title} onInput={(event) => setTitle(event.currentTarget.value)} />
        </label>
      )}
      {!open && (
        <label>Description
          <textarea rows={5} value={body} onInput={(event) => setBody(event.currentTarget.value)} />
        </label>
      )}
      {files.length > 0 && (
        <fieldset aria-label="Files to commit">
          {files.map((file) => (
            <label key={file.path}>
              <input type="checkbox" checked={picked.has(file.path)} onChange={(event) => {
                const next = new Set(picked);
                event.currentTarget.checked ? next.add(file.path) : next.delete(file.path);
                setPicked(next);
              }} />
              <code>{file.path}</code>
              {file.change !== "changed" && <span class="muted">{file.change}</span>}
            </label>
          ))}
        </fieldset>
      )}
      {contents.more > 0 && <p class="muted">{`${contents.more} more changed files are not listed. Commit those yourself.`}</p>}
      <p class="muted">
        {nothing ? "Nothing here differs from GitHub yet."
          : `${contents.makes ? "New branch " : ""}${contents.target} → ${contents.base}${!open && commits ? `, with ${commits} ${commits === 1 ? "commit" : "commits"} already made` : ""}`}
      </p>
      {problem && <p class="error" role="alert">{problem}</p>}
      <div class="pull-actions">
        <button type="submit" class="primary" disabled={busy || sending || (!open && !commits && picked.size === 0) || (open && nothing)} title={busy ? "Available when the turn ends" : undefined}>
          {sending ? (open ? "Pushing…" : "Opening…") : open ? "Push" : "Open pull request"}
        </button>
        <button type="button" disabled={sending} onClick={close}>Cancel</button>
        {!open && <label><input type="checkbox" checked={draft} onChange={(event) => setDraft(event.currentTarget.checked)} />Draft</label>}
      </div>
    </form>
  );
}
