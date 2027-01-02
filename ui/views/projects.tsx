import { SessionSizes, WorktreeSizes, size } from "../components/storage-review.tsx";
import { useState } from "preact/hooks";
import { api, ApiProblem, post } from "../api.ts";
import { Loading, useLoad, SessionLink } from "../components/common.tsx";
import { messageOf } from "../format.ts";
import { folderLabels } from "../state/session-words.ts";
import { go } from "../state/route.ts";
import { entryOf, listed, saveSidebar, sidebar, sessionName } from "../state/session-list.ts";
import type { Projects } from "../../src/serve/projects-api.ts";

export function ProjectsView() {
  const loaded = useLoad(() => api("/api/projects") as Promise<Projects>);
  return loaded ? <Organizer initial={loaded} /> : null;
}

// Retain unsent stories in this window when visiting another screen.
const stories = new Map<string, { text: string; source: string }>();

function Organizer({ initial }: { initial: Projects }) {
  const [data, setData] = useState(initial);
  const [selected, select] = useState(initial.projects[0]?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [, redraw] = useState(0);
  const p = data.projects.find(item => item.id === selected);
  const labels = folderLabels(p?.folders ?? []);
  const draft = selected && stories.get(selected) || { text: "", source: "" };
  function edit(fields: Partial<typeof draft>) {
    if (!selected) return;
    const next = { ...draft, ...fields };
    if (next.text || next.source) stories.set(selected, next);
    else stories.delete(selected);
    redraw(n => n + 1);
  }
  async function refresh() {
    setBusy(true);
    try {
      const next = await api<Projects>("/api/projects");
      setData(next);
      setStale(false);
      setError(undefined);
    } catch (e) { setError(messageOf(e)); }
    finally { setBusy(false); }
  }
  async function save(action: string, values: Record<string, unknown>, form?: HTMLFormElement) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const next = await post("/api/projects", { revision: data.revision, project: selected, action, ...values }) as Projects;
      setData(next);
      if (action === "create") select(next.projects[0]!.id);
      if (action === "story" && selected && stories.get(selected) === draft) edit({ text: "", source: "" });
      form?.reset();
    } catch (e) {
      setError(messageOf(e));
      setStale(e instanceof ApiProblem && e.body.reason === "stale-projects");
    }
    finally { setBusy(false); }
  }
  const submit = (action: string) => (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    void save(action, Object.fromEntries(new FormData(form)), form);
  };
  return <section class="project-hub">
    <h2>Projects</h2>
    <p class="muted">Collect ideas before you have a folder. Linking a folder does not grant access or send anything.</p>
    <fieldset disabled={busy}>
      <form onSubmit={submit("create")}><input name="name" aria-label="Project name" required maxLength={120} placeholder="Project name"/><button>Create project</button></form>
      {error && <p role="alert" class="error">{error}</p>}
      {stale && <button onClick={refresh}>Refresh projects and keep drafts</button>}
      {p && <>
        <label>Project <select aria-label="Project" value={selected} onChange={e => select(e.currentTarget.value)}>{data.projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <div key={p.id}>
          <h3>Stories</h3>
          <form onSubmit={submit("story")}>
            <textarea name="text" value={draft.text} onInput={e => edit({text:e.currentTarget.value})} aria-label="Story" rows={3} placeholder="Paste a story and acceptance criteria" required maxLength={32000}/>
            <input name="source" value={draft.source} onInput={e => edit({source:e.currentTarget.value})} aria-label="Source" placeholder="Optional ticket ID or URL"/><button>Add story</button>
          </form>
          {p.stories.map(story => <article key={story.id}>
            <p class="story-text">{story.text}</p>
            {story.source && <p class="muted">Source: {story.source}</p>}
            <button onClick={() => void save("toggle", {story:story.id})}>{story.done ? "Reopen" : "Mark done"}</button>
            {story.sessions.length > 0 && <ul class="story-sessions">{story.sessions.map(id => <li key={id}><SessionLink id={id} status={entryOf(id)?.status}/></li>)}</ul>}
            {!story.done && <>
              <div class="start-modes">{p.folders.map(folder => <button key={folder} title={folder} onClick={() => go({view:"new", folder, story: { id:story.id, projectId:p.id, revision:data.revision, text:story.text }})}>Work in {labels.get(folder) ?? folder}</button>)}</div>
              <form onSubmit={submit("attach")}><input type="hidden" name="story" value={story.id}/>
                <select name="session" aria-label="Existing conversation" required><option value="">Choose a session</option>
                  {listed.value.filter(e => !e.brief && !story.sessions.includes(e.id)).map(e => <option key={e.id} value={e.id}>{sessionName(e.id)}</option>)}
                </select><button>Link session</button>
              </form>
            </>}
          </article>)}
          <h3>Folders</h3>
          <form onSubmit={submit("link")}><input aria-label="Folder path" name="path" placeholder="Full folder path" required/><button>Link folder</button></form>
          {p.folders.map(folder => <article key={folder}>
            <button onClick={() => go({ view: "new", folder })}>{folder}</button>
            <details><summary>Manage link</summary>
              <form onSubmit={submit("link")}><input name="previous" type="hidden" value={folder}/><input required name="path" aria-label="Replacement folder"/><button>Relink</button></form>
              <button onClick={() => void save("unlink", {path:folder})}>Unlink — keep files and sessions</button>
            </details>
          </article>)}
          <button onClick={() => void save("workspace", {})}>Create workspace in projects home</button>
        </div>
      </>}
      <details><summary>Projects home</summary><p>{data.home} · New workspaces only</p>
        <form onSubmit={submit("home")}><input name="path" aria-label="New projects home" required placeholder="Existing folder"/><button>Set home</button></form>
      </details>
    </fieldset>
  </section>;
}

export function MaintenanceView() {
  const [status, setStatus] = useState({ key: 0, message: "" });
  return <Inventory key={status.key} message={status.message} refresh={message => setStatus({ key: status.key + 1, message })} />;
}

/** Outputs and drafts, named only when there are some. */
const extras = (outputs: number, drafts: number) => (outputs ? ` · Tool outputs ${size(outputs)}` : "") + (drafts ? ` · Saved drafts ${size(drafts)}` : "");

function Inventory({ message, refresh }: { message: string; refresh: (message: string) => void }) {
  const [error, setError] = useState<string>();
  const inventory = useLoad(() => api("/api/maintenance"));
  if (!inventory) return <Loading />;
  return <section class="project-hub">
    <h2>Storage & maintenance</h2>
    {message && <p role="status">{message}</p>}
    <p>{inventory.records} session {inventory.records === 1 ? "record" : "records"} · {size(inventory.bytes)}{extras(inventory.outputs, inventory.drafts)}</p>
    <p>Trash · {inventory.trashRecords} {inventory.trashRecords === 1 ? "record" : "records"} · {size(inventory.trashBytes)}{extras(inventory.trashOutputs, inventory.trashDrafts)}</p>
    <p>Shared checkpoints · {size(inventory.checkpoints)}</p>
    <p class="muted">Deleting a session can free less than its size here: sessions, also those in Trash, can share checkpoints.</p>
    {inventory.unknown > 0 && <p role="alert">Incomplete scan: skipped {inventory.unknown} inaccessible entries or links.</p>}
    <h3>Sidebar history</h3>
    <label>Show ended conversations active within {" "}
      <select value={sidebar.value.archiveDays ?? 0} onChange={event => {
        setError(undefined);
        void saveSidebar("archiveDays", "history", Number(event.currentTarget.value)).catch(e => setError(messageOf(e)));
      }}>
        <option value={0}>All time</option>
        {[30,90,180].map(n => <option key={n} value={n}>{n} days</option>)}
      </select>
    </label>
    <p class="muted">Older ones leave the sidebar but stay in Sessions. Nothing is deleted.</p>
    {error && <p role="alert" class="error">{error}</p>}
    <h3>Linked folders</h3>
    {inventory.folders.map((folder: {path:string;status:string}) => <p key={folder.path}>{folder.path} · {folder.status}</p>)}
    <button onClick={() => go({view:"projects"})}>Manage project links</button>
    <h3>Worktrees</h3>
    <WorktreeSizes />
    <pre class="story-text">{inventory.worktrees}</pre>
    <p class="muted">To remove a worktree, open its session. Nothing is deleted automatically.</p>
    <button onClick={() => refresh("")}>Refresh inventory</button>
    <SessionSizes rows={inventory.sessions} refresh={refresh} interrupted={inventory.interruptedRestore} />
  </section>;
}
