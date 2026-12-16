/** The new-session form: provider, model, project folder and permission level; Start opens the session live. */
import { SavedDraft } from "../components/saved-draft.tsx";
import { post } from "../api.ts";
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
const returnToChat = signal(false);
export function NewSessionView() {
  const source = route.value.route;
  const project = source.view === "new" ? source : undefined;
  const [mode, setMode] = useState(() => project?.chat ?? returnToChat.peek());
  const chat = mode && !project?.fromChat && !project?.folder;
  useEffect(() => { returnToChat.value = false; }, []);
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
  // What is still to choose before Start can start anything: said beside it, as it stays disabled.
  const missing = [
    ...(form.provider.value ? (form.model.value ? [] : ["a model"]) : ["a provider"]),
    ...(chat && form.provider.value && !form.connected.has(form.provider.value) ? ["a connected provider"] : []),
    ...(chat ? (chatDraft.value.trim() ? [] : ["a message"]) : form.cwd.value.trim() ? [] : ["a project folder"]),
  ];
  return (
    <>
      <h2>New session</h2>
      {project?.story && <details><summary>Story · added as an unsent draft</summary><p class="story-text">{project.storyText}</p></details>}
      {project?.fromChat ? <p class="facts">New project session from {project.fromChat}. Only the link carries over, not chat contents or permissions.</p> : !project?.folder && <div class="start-modes" role="group" aria-label="Session type">
        <button disabled={starting.value} aria-pressed={!chat} onClick={() => { setMode(false); }}>Project</button>
        <button disabled={starting.value} aria-pressed={chat} onClick={() => { setMode(true); }}>Chat only</button>
        <span class="muted">{chat ? "No folder, tools or memory" : "Choose a folder and its access"}</span>
      </div>}
      <form
        id="new-session-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (starting.peek() || missing.length) return;
          starting.value = true;
          problem.value = undefined;
          try {
            const { provider, model, thinking, contextWindow } = form.values();
            const started = await post("/api/sessions", chat
              ? { provider, model, thinking, contextWindow, chatOnly: true, firstMessage: chatDraft.value.trim() }
              : { ...form.values(), fromChat: project?.fromChat });
            if (chat) { chatDraft.value = ""; setMode(false); }
            if (project?.story) {
              try {
                const live = await openSession(started.id);
                // Imported text is reference material, never a slash command or goal shortcut.
                if (!live.draft.value && project.storyText) live.draft.value = "Story (reference only):\n" + project.storyText;
                await post("/api/projects", { action: "attach", project: project.projectId, revision: project.revision, story: project.story, session: started.id });
              } catch (e) {
                problem.value = "Session started but not linked. Open it from the sidebar and link manually. " + messageOf(e);
                return;
              }
            }
            go({ view: "live", id: started.id });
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
        {form.provider.value && !form.connected.has(form.provider.value) && <button type="button" onClick={() => { returnToChat.value = chat; go({ view: "providers", provider: form.provider.value }); }}>Connect {form.provider.value}</button>}
        <p class="start-row">
          <button type="submit" aria-busy={starting.value} disabled={starting.value || missing.length > 0} aria-describedby={missing.length > 0 ? "start-missing" : undefined}>
            {starting.value ? "Starting…" : chat ? "Send" : "Start"}
          </button>
          {missing.length > 0 && (
            <span id="start-missing" class="muted">
              {`Choose ${missing.join(" and ")} to start.`}
            </span>
          )}
        </p>
        <ProblemLine problem={problem} />
      </form>
    </>
  );
}
