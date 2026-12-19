/** The new-session form: provider, model, project folder and permission level; Start opens the session live. */
import { SavedDraft } from "../components/saved-draft.tsx";
import type { Projects } from "../../src/serve/projects-api.ts";
import { api, post } from "../api.ts";
import { openSession } from "../state/sessions.ts";
import { messageOf } from "../format.ts";
import { go, route } from "../state/route.ts";
import { StartForm, startForm } from "../state/start-settings.ts";
import { signal, useSignal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import { ProblemLine, useLoad } from "../components/common.tsx";
import { StartFields } from "../components/start-fields.tsx";

// In-memory only: keep an unsent question across login, never write it into settings.
const chatDraft = signal("");

export function NewSessionView() {
  const source = route.value.route;
  const project = source.view === "new" ? source : undefined;
  const [mode, setMode] = useState(project?.chat ?? false);
  const chat = mode && !project?.fromChat && !project?.folder;
  const created = useSignal<string | undefined>(undefined);
  const starting = useSignal(false);
  const problem = useSignal<string | undefined>(undefined);
  const forms = useLoad(async () => {
    const result = await startForm(problem);
    const chatForm = new StartForm(result.providers, problem);
    for (const name of result.connected) chatForm.connected.add(name);
    chatForm.provider.value = result.provider.value;
    chatForm.model.value = result.model.value;
    chatForm.models.value = result.models.value;
    chatForm.wantedThinking.value = result.wantedThinking.value;
    if (project?.folder) await result.chooseFolder(project.folder);
    return { project: result, chat: chatForm };
  });
  const form = chat ? forms?.chat : forms?.project;
  const cwd = form?.cwd.value;
  // Where the session works is offered for a git folder (ticket 07): asked once typing pauses.
  useEffect(() => {
    if (!form || cwd === undefined) return;
    if (chat) return;
    const timer = setTimeout(() => {
      void form.loadWorkIn(cwd);
      if (form.followsSettings && cwd) void form.applyDefaults(cwd.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [form, cwd, chat]);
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
    ...(chat && form.provider.value && !form.connected.has(form.provider.value) ? ["a connected provider"] : []),
    ...(chat ? (chatDraft.value.trim() ? [] : ["a message"]) : form.cwd.value.trim() ? [] : ["a project folder"]),
  ];
  // Start waits for the folder in the field to be checked, so what it starts is what the form says.
  // A missing folder leaves Start on: it checks again, as a drive that was offline may be back.
  const place = chat ? undefined : form.place.value?.state;
  const waiting = missing.length > 0 ? `Choose ${missing.join(" and ")} to start.`
    : place === "checking" ? "Checking the folder…" : "";
  return (
    <>
      <h2>New session</h2>
      {project?.story && <details><summary>Story · added as an unsent draft</summary><p class="story-text">{project.story.text}</p></details>}
      {project?.fromChat ? <p class="facts">New project session from {project.fromChat}. Only the link carries over, not chat contents or permissions.</p> : !project?.folder && <div class="start-modes" role="group" aria-label="Session type">
        <button disabled={starting.value} aria-pressed={!chat} onClick={() => { setMode(false); }}>Project</button>
        <button disabled={starting.value} aria-pressed={chat} onClick={() => { setMode(true); }}>Chat only</button>
        <span class="muted">{chat ? "No folder, tools or memory" : "Choose a folder and its access"}</span>
      </div>}
      <form
        id="new-session-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (starting.peek() || created.peek() || waiting) return;
          starting.value = true;
          problem.value = undefined;
          try {
            if (!chat && form.place.peek()?.state === "missing") {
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
            const { provider, model, thinking, contextWindow } = form.values();
            const started = await post("/api/sessions", chat
              ? { provider, model, thinking, contextWindow, chatOnly: true, firstMessage: chatDraft.value.trim() }
              : { ...form.values(), fromChat: project?.fromChat });
            if (chat) { chatDraft.value = ""; setMode(false); }
            if (project?.story) return finishStory(started.id, "attach");
            if (route.peek().route === source) go({ view: "live", id: started.id });
          } catch (error) {
            problem.value = messageOf(error);
            starting.value = false;
          }
        }}
      >
        {chat && <textarea class="home-question" aria-label="Chat message" placeholder="What would you like to work on?" rows={4} value={chatDraft.value} disabled={starting.value}
          onInput={e => chatDraft.value = e.currentTarget.value}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />}
        {chat && <SavedDraft id="home" draft={chatDraft} />}
        <StartFields form={form} workIn chat={chat} />
        {form.provider.value && !form.connected.has(form.provider.value) && <button type="button" onClick={() => { go({ view: "providers", provider: form.provider.value, returnTo: { ...project, view: "new", chat } }); }}>Connect {form.provider.value}</button>}
        <p class="start-row">
          <button type="submit" aria-busy={starting.value} disabled={starting.value || !!waiting} aria-describedby={waiting ? "start-missing" : undefined}>
            {starting.value ? "Starting…" : chat ? "Send" : "Start"}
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
