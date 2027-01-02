import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { api, post } from "../api.ts";
import { messageOf } from "../format.ts";
import { go } from "../state/route.ts";
import { useLoad } from "../components/common.tsx";
import { isBuiltin, type BotCard, type Library } from "../../src/bot-names.ts";
import css from "../bots.css" with { type: "text" };

const marks: Record<string, string> = {
  quartermaster: "M12 2a10 10 0 1 0 .01 0M12 2c-6 4-6 16 0 20 6-4 6-16 0-20M2 12h20",
  implementer: "m7 6-6 6 6 6M17 6l6 6-6 6M14 3l-4 18",
  researcher: "M10 3a7 7 0 1 0 .01 0M15 15l6 6M7 10h6M10 7v6",
  "release-manager": "M6 20V7m-4 4 4-4 4 4M6 15h8a4 4 0 0 0 4-4V7M18 2a2.5 2.5 0 1 0 .01 0",
  lookout: "M2 12Q12-3 22 12 12 27 2 12M12 9a3 3 0 1 0 .01 0",
  caretaker: "M12 2 3 6v6q1 7 9 10 8-3 9-10V6ZM8 12l3 3 5-6",
  scribe: "M3 21l5-1L21 7l-4-4L4 16ZM13 7l4 4M3 21h17",
};
function Mark({ id }: { id: string }) {
  return <svg width="21" height="21" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
    <path d={marks[id] ?? "M12 3v4M4 9h16v11H4ZM9 13v2m6-2v2M1 12v5m22-5v5"} />
  </svg>;
}
const roles: Record<string, string> = {
  explorer: "Explore files · read only", developer: "Develop code · edits and commands",
  researcher: "Research · read and search the web", editor: "Edit documents · file changes",
  debugger: "Debug · edits and commands",
};
type Draft = Pick<BotCard, "label" | "description" | "persona" | "automatic" | "specialist"> & { id?: BotCard["id"] };
const blank = (): Draft => ({ label: "", description: "", persona: "", specialist: "explorer", automatic: true });
let unsent: { draft: Draft; revision: number } | undefined;

export function BotsView() {
  const initial = useLoad(() => api<Library>("/api/bots"));
  return initial ? <LibraryView initial={initial} /> : <p role="status">Loading bots…</p>;
}

function LibraryView({ initial }: { initial: Library }) {
  const [library, setLibrary] = useState(initial);
  const [selected, select] = useState(unsent?.draft.id ?? initial.bots[0]!.id);
  const [draft, setDraft] = useState(unsent?.draft);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [reset, askReset] = useState(false);
  const bot = library.bots.find(item => item.id === selected) ?? library.bots[0]!;
  const detail = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);
  const editing = !!draft;
  useLayoutEffect(() => {
    if (editing) detail.current?.querySelector<HTMLInputElement>("input")?.focus();
    else if (wasEditing.current) detail.current?.querySelector<HTMLElement>("h3")?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const edit = (next?: Draft) => {
    unsent = next && { draft: next, revision: unsent?.revision ?? library.revision };
    setDraft(next);
    setError("");
    setNotice("");
    askReset(false);
  };
  async function save(action: "reset" | "save", changed: Draft) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next: Library = await post("/api/bots", { ...changed, revision: unsent?.revision ?? library.revision, action });
      const saved = next.bots.find(b => changed.id ? b.id === changed.id : b.label === changed.label.trim())!;
      setLibrary(next);
      select(saved.id);
      edit();
      setNotice(saved.label + (action === "reset" ? " restored." : " saved.") + " Changes apply to new conversations.");
    } catch (e) { setError(messageOf(e)); }
    finally { setBusy(false); }
  }
  return <section class="bots">
    <style>{css}</style>
    <header>
      <button type="button" class="bot-back" disabled={busy} onClick={() => go({ view: "center" })}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M14 8H2m5-5L2 8l5 5"/></svg>
        Command center</button>
      <h2>Bots</h2>
      {!draft && <button disabled={busy} onClick={() => edit(blank())}>New bot</button>}
    </header>
    <p class="muted">Quartermaster can assign work to these bots and bring their answers back to your chat.</p>
    <div class="bot-layout">
      {!draft && <select class="bot-picker" aria-label="Choose bot" value={selected} disabled={busy}
        onChange={event => {
          const match = library.bots.find(item => item.id === event.currentTarget.value);
          if (match) { select(match.id); edit(); }
        }}>
        {library.bots.map(item => <option value={item.id} key={item.id}>
          {item.label} · {item.id === "quartermaster" ? "Lead" : item.automatic ? "Auto" : "Manual"}
        </option>)}
      </select>}
      <nav aria-label="Bot library">
        {library.bots.map(item => <button type="button" key={item.id} disabled={busy || !!draft}
          aria-pressed={item.id === selected && (!draft || !!draft.id)}
          onClick={() => { select(item.id); edit(); }}>
          <Mark id={item.id} /><span>{item.label}</span>
          <small>{item.id === "quartermaster" ? "Lead" : item.automatic ? "Auto" : "Manual"}</small>
        </button>)}
      </nav>
      <div class="bot-detail" ref={detail} key={draft ? "edit" : bot.id}>
        {draft ? <form onSubmit={e => { e.preventDefault(); void save("save", draft); }}>
          <h3>{draft.id ? "Edit " + bot.label : "New bot"}</h3>
          <fieldset disabled={busy}>
            {!isBuiltin(draft.id) && <label>Name<input required autoFocus maxLength={40} value={draft.label}
              onInput={e => edit({ ...draft, label: e.currentTarget.value })} placeholder="Accessibility reviewer" /></label>}
            <label>When to use this bot<input required maxLength={120} value={draft.description}
              onInput={e => edit({ ...draft, description: e.currentTarget.value })} placeholder="Check keyboard navigation and screen reader labels" /></label>
            {!isBuiltin(draft.id) && <label>Worker access<select value={draft.specialist} onChange={e => edit({ ...draft, specialist: e.currentTarget.value })}>
              {Object.entries(roles).filter(([id]) => id !== "debugger").map(([id,label]) => <option value={id}>{label}</option>)}
            </select></label>}
            <label>Persona<textarea required rows={draft.id ? 9 : 5} maxLength={8000} value={draft.persona} onInput={e => edit({ ...draft, persona: e.currentTarget.value })}
              placeholder="Describe the mission, what to check and how to report results." /></label>
            {draft.id !== "quartermaster" && <label class="bot-toggle"><input type="checkbox" checked={draft.automatic}
              onChange={e => edit({ ...draft, automatic: e.currentTarget.checked })} /> Allow automatic delegation</label>}
            <p class="muted">{draft.id !== "quartermaster" && draft.automatic && "Quartermaster can assign matching work in new chats. "}The model sees this persona when the bot runs. Keep secrets out.</p>
            <footer><button class="bot-primary" type="submit">{busy ? "Saving…" : draft.id ? "Save changes" : "Create bot"}</button>
              <button type="button" onClick={() => edit()}>Cancel</button></footer>
          </fieldset>
        </form> : <>
          <div class="bot-heading"><h3 tabIndex={-1}>{bot.label}</h3><span class="muted">{isBuiltin(bot.id) ? bot.modified ? "Customized" : "Built in" : "Custom"}</span></div>
          <p>{bot.description}</p>
          <footer>
            <button class="bot-primary" disabled={busy} onClick={() => go({ view: "new", bot: bot.id, center: bot.id === "quartermaster" })}>Start session</button>
            <button disabled={busy} onClick={() => edit({ ...bot })}>Edit persona</button>
          </footer>
          {bot.id !== "quartermaster" && <div class="bot-routing">
            <label class="bot-toggle"><input type="checkbox" checked={bot.automatic} disabled={busy}
              onChange={e => void save("save", { ...bot, automatic: e.currentTarget.checked })} /> Allow automatic delegation</label>
            <p class="muted">{roles[bot.specialist]} · Saves immediately for new chats.</p>
          </div>}
          {notice && <p role="status">{notice}{" "}
            <button class="link" onClick={() => go({ view: "new", center: true })}>Start a new Command center chat</button>
          </p>}
          {error && <p role="alert" class="error">{error}</p>}
          <h4>Persona</h4>
          <div class="bot-copy">{bot.persona.split(/\n\s*\n/).map(section => {
            const [first, ...rest] = section.split("\n");
            return first?.startsWith("## ") ? <><h5>{first.slice(3)}</h5><p>{rest.join("\n")}</p></> : <p>{section}</p>;
          })}</div>
          <h4>Specialists in a standalone session</h4>
          <p class="muted">{bot.agents.join(" · ")}</p>
          {bot.modified && isBuiltin(bot.id) && (reset ? <footer>
            <span>Replace your edits with the original?</span>
            <button disabled={busy} onClick={() => void save("reset", bot)}>Restore original</button>
            <button onClick={() => askReset(false)}>Cancel</button>
          </footer> : <button class="link" onClick={() => askReset(true)}>Reset to original…</button>)}
        </>}
        {draft && error && <p role="alert" class="error">{error}</p>}
      </div>
    </div>
  </section>;
}
