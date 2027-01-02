/** The new-session form: provider, model, project folder and permission level; Start opens the session live. */
import { SavedDraft } from "../components/saved-draft.tsx";
import type { Projects } from "../../src/serve/projects-api.ts";
import { api, post } from "../api.ts";
import { keepFirstMessage, openSession } from "../state/sessions.ts";
import { messageOf } from "../format.ts";
import { go, route } from "../state/route.ts";
import { pendingPick } from "../state/plan-pick.ts";
import { LibraryButton, pickHint, PickTag } from "../components/studio.tsx";
import type { PlanPick } from "../../src/plan-draft.ts";
import { shellReady } from "../state/shell-ready.ts";
import { providerTitle } from "../state/providers.ts";
import { startForm } from "../state/start-settings.ts";
import { signal, useSignal } from "@preact/signals";
import { useEffect, useLayoutEffect } from "preact/hooks";
import { ProblemLine, useLoad } from "../components/common.tsx";
import { StartFields } from "../components/start-fields.tsx";

// In-memory only: keep an unsent question across login, never write it into settings.
const savedQuestion = signal("");

/**
 * Send the first message through the session's own composer, so a command or a goal means what it does there.
 * One that cannot be opened here has still started: the text waits in its composer, unsent, for when it opens.
 */
async function sendFirst(id: string, text: string, firstMessage: typeof savedQuestion, pick?: PlanPick): Promise<void> {
  if (firstMessage.peek().trim() === text) firstMessage.value = "";
  let session;
  try {
    session = await openSession(id);
  } catch {
    // The live view, shown next, opens it again.
    return keepFirstMessage(id, text);
  }
  session.draft.value = text;
  session.pick.value = pick;
  void session.submit();
}

export function NewSessionView() {
  const source = route.value.route;
  const project = source.view === "new" ? source : undefined;
  const fresh = useSignal("");
  const firstMessage = project?.center ? fresh : savedQuestion;
  const created = useSignal<string | undefined>(undefined);
  const starting = useSignal(false);
  const problem = useSignal<string | undefined>(undefined);
  const form = useLoad(async () => {
    const result = await startForm(problem);
    if (project?.center) result.bot.value = "quartermaster";
    else if (project?.bot) result.bot.value = project.bot;
    const folder = project?.folder ?? (project?.choose ? "" : result.defaultFolder.peek());
    if (folder) await result.chooseFolder(folder);
    return result;
  });
  const cwd = form?.cwd.value;
  const picking = pendingPick.value;
  // Ready to type: the message, or the folder when that is what there is to choose. As the form appears, not a
  // moment later, when it would take the focus from a field just clicked and what is typed there with it.
  const loaded = form !== undefined;
  useLayoutEffect(() => {
    if (loaded) document.querySelector<HTMLElement>(`#new-session-form [name=${project?.choose ? "cwd" : "firstMessage"}]`)?.focus();
  }, [loaded]);
  // Where the session works is offered for a git folder (ticket 07): asked once typing pauses.
  useEffect(() => {
    if (!form || cwd === undefined) return;
    const timer = setTimeout(() => {
      void form.loadWorkIn(cwd);
      if (form.followsSettings && cwd) void form.applyDefaults(cwd.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [form, cwd]);
  if (!form) return null;
  // Never repeat Start once we have an ID, even if fetching the draft's session failed.
  async function finishStory(id: string, action: "attach" | "retry" | "open") {
    const story = project?.story;
    if (!story || (action !== "attach" && starting.peek())) return;
    starting.value = true;
    problem.value = undefined;
    try {
      const session = await openSession(id);
      if (!session.draft.peek()) session.draft.value = "Story (reference only):\n" + story.text;
      if (action !== "open") {
        let revision = story.revision;
        let linked = false;
        if (action === "retry") {
          const data = await api<Projects>("/api/projects");
          const owner = data.projects.find(p => p.id === story.projectId);
          const current = owner?.stories.find(s => s.id === story.id);
          if (!current || current.text !== story.text) {
            throw new Error("The original story is unavailable or changed. Open the session and review the project before linking manually.");
          }
          // A lost acknowledgement doesn't imply that the write failed.
          linked = current.sessions.includes(id);
          revision = data.revision;
        }
        if (!linked) await post("/api/projects", { action: "attach", project: story.projectId, story: story.id, session: id, revision });
      }
      if (route.peek().route === source) go({ view: "live", id });
    } catch (error) {
      created.value = id;
      problem.value = messageOf(error);
    } finally {
      starting.value = false;
    }
  }
  if (created.value) {
    const id = created.value;
    return <section aria-label="Story link recovery">
      <h2>Session started</h2>
      <p>Session <code>{id}</code> was created. The story link could not be confirmed. Retrying won’t start another session or send the draft.</p>
      <ProblemLine problem={problem} />
      <div class="start-modes" aria-busy={starting.value}>
        <button type="button" disabled={starting.value} onClick={() => void finishStory(id, "open")}>Open session</button>
        <button type="button" disabled={starting.value} onClick={() => void finishStory(id, "retry")}>Retry link</button>
      </div>
    </section>;
  }
  // What is still to choose before Start can start anything: said beside it, as it stays disabled.
  const missing = [
    ...(form.provider.value ? (form.model.value ? [] : ["a model"]) : ["a provider"]),
    ...(form.cwd.value.trim() ? [] : ["a project folder"]),
  ];
  // Start waits for the folder in the field to be checked, so what it starts is what the form says.
  // A missing folder leaves Start on: it checks again, as a drive that was offline may be back.
  const place = form.place.value?.state;
  const connect = form.provider.value !== "" && !form.connected.has(form.provider.value) ? providerTitle(form.provider.value) : undefined;
  const waiting = connect && !form.model.value ? `Connect ${connect} to start.`
    : missing.length > 0 ? `Choose ${missing.join(" and ")} to start.`
    : place === "checking" ? "Checking the folder…" : "";
  return (
    <>
      <h2>New session</h2>
      {project?.story && <details><summary>Story · added as an unsent draft</summary><p class="story-text">{project.story.text}</p></details>}
      {project?.fromChat && <p class="facts">New project session from {project.fromChat}. Only the link carries over, not chat contents or permissions.</p>}
      <form
        id="new-session-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (starting.peek() || created.peek() || waiting) return;
          starting.value = true;
          problem.value = undefined;
          try {
            if (form.place.peek()?.state === "missing") {
              const asked = form.cwd.peek().trim();
              await form.loadWorkIn(asked);
              const again = form.place.peek();
              // Start only the folder just checked: one typed or picked meanwhile waits for its own check.
              if (again?.folder !== asked || (again.state !== "ready" && again.state !== "unchecked")) {
                if (again?.folder === asked && again.state === "missing") problem.value = again.problem;
                starting.value = false;
                return;
              }
            }
            const text = project?.story ? "" : firstMessage.peek().trim();
            const center = project?.center || form.bot.peek() === "quartermaster";
            const started = await post("/api/sessions", { ...form.values(), ...(center ? { mode: "lead" } : {}), fromChat: project?.fromChat });
            if (project?.story) return finishStory(started.id, "attach");
            const picked = project?.story ? undefined : pendingPick.peek();
            pendingPick.value = undefined;
            if (text || picked) await sendFirst(started.id, text, firstMessage, picked);
            if (center && !text && !picked) await openSession(started.id).catch(() => undefined);
            if (route.peek().route === source) go(center ? { view: "center", conversation: started.id } : { view: "live", id: started.id });
          } catch (error) {
            problem.value = messageOf(error);
            starting.value = false;
          }
        }}
      >
        {!project?.story && <label class="first-message-label" for="first-message">What would you like to work on? <span class="muted">(optional)</span></label>}
        {!project?.story && picking && <PickTag pick={picking} remove={() => { pendingPick.value = undefined; }} />}
        {!project?.story && <textarea id="first-message" class="home-question" name="firstMessage" placeholder={picking ? pickHint(picking) : "Describe a task or leave blank to start a chat"} rows={3} value={firstMessage.value} disabled={starting.value}
          onFocus={() => shellReady(form.cwd.peek().trim())}
          onInput={e => { firstMessage.value = e.currentTarget.value; shellReady(form.cwd.peek().trim()); }}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />}
        {!project?.story && <div class="first-message-tools">
          {!picking && <LibraryButton />}
          <SavedDraft id="home" draft={firstMessage} />
        </div>}
        <StartFields form={form} workIn lead={project?.center} />
        {connect && <button type="button" onClick={() => { go({ view: "providers", provider: form.provider.value, returnTo: { ...project, view: "new", folder: form.cwd.peek().trim() || undefined } }); }}>Connect {connect}</button>}
        <p class="start-row">
          <button type="submit" aria-busy={starting.value} disabled={starting.value || !!waiting} aria-describedby={waiting ? "start-missing" : undefined}>
            {starting.value ? "Starting…" : !project?.story && firstMessage.value.trim() ? "Send" : "Start"}
          </button>
          {waiting && (
            <span id="start-missing" class="muted">
              {waiting}
            </span>
          )}
        </p>
        <ProblemLine problem={problem} />
      </form>
    </>
  );
}
