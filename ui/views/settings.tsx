/**
 * The Settings screen (milestone four, ticket 12): the settings in effect and
 * where each came from, the prompt preview, the "always allow" rules and the
 * network log. It edits the files the engine reads (`config.json`, the prompt
 * files, `permissions.json`) through the core and keeps nothing itself: each
 * section reads afresh whenever it is shown. Everything that comes from the
 * project is marked as such.
 */
import { Loading } from "../components/common.tsx";
import { useEffect, useRef, useState } from "preact/hooks";
import { autoCollapseOutput } from "../state/details.ts";
import { api, post } from "../api.ts";
import { canPickFolder, pickFolder } from "../state/folder-picker.ts";
import { go } from "../state/route.ts";
import { messageOf, sentence } from "../format.ts";
import { SECTION_WORDS, SETTINGS_SECTIONS, settingsFolder, settingsSearch, settingsSection } from "../state/settings.ts";
import { Extensions, Mcp, Memory, Skills, Switch } from "./settings-extensible.tsx";
import { Appearance } from "./settings-appearance.tsx";
import { ErrorLine, FilePath, Source, useFresh } from "../components/settings-parts.tsx";

const query = (cwd: string) => (cwd ? `?cwd=${encodeURIComponent(cwd)}` : "");

/** A JSON value as one line, `none` for null. */
const shown = (value: unknown) => (value === null ? "none" : typeof value === "string" ? value : JSON.stringify(value));




export function SettingsView() {
  const [typed, setTyped] = useState(settingsFolder.value);
  const [recent, setRecent] = useState<string[]>();
  useEffect(() => {
    api("/api/folders/recent").then(
      (body) => {
        setRecent(body.folders);
        // The most recent folder, until one is chosen.
        if (!settingsFolder.value && body.folders[0]) {
          settingsFolder.value = body.folders[0];
          // Not over a path being typed.
          setTyped(typed => typed || body.folders[0]);
        }
      },
      () => setRecent([]),
    );
  }, []);
  // What Ctrl+K was asked to look for here, taken once.
  const [search, setSearch] = useState(() => settingsSearch.peek());
  useEffect(() => { settingsSearch.value = ""; }, []);
  const [jump, setJump] = useState<string>();
  const section = settingsSection.value;
  // Wait for the destination's asynchronous data, but never activate a control.
  useEffect(() => {
    if (!jump || section === "general") return;
    const root = document.getElementById("settings");
    if (!root) return;
    const observer = new MutationObserver(focus);
    function focus() {
      const panel = document.getElementById("settings-" + section);
      if (!panel) return;
      observer.disconnect();
      const control = panel.querySelector<HTMLElement>(jump!);
      if (!control) panel.tabIndex = -1;
      (control ?? panel).focus();
      setJump(undefined);
    }
    observer.observe(root, {childList:true, subtree:true});
    focus();
    return () => observer.disconnect();
  }, [section, jump]);
  const cwd = settingsFolder.value;
  const [folderProblem, setFolderProblem] = useState<string>();
  const [loading, setLoading] = useState(false);
  const loads = useRef(0);
  /**
   * Switch only to a folder that is there: otherwise the loaded folder stays, and so does the typed path.
   * Only that is checked: a broken config file still loads, so its sections can say what is wrong with it.
   * The newest Load wins; an older answer, arriving later, is dropped.
   */
  async function load(folder: string) {
    const request = ++loads.current;
    setFolderProblem(undefined);
    if (!folder) { settingsFolder.value = ""; setLoading(false); return; }
    setLoading(true);
    let problem: string | undefined;
    try {
      const check = await api<{ exists?: boolean; problem?: string }>(`/api/folders/check?cwd=${encodeURIComponent(folder)}`);
      if (check.exists === false) problem = check.problem ?? `The folder ${folder} does not exist.`;
    } catch (error) {
      problem = messageOf(error);
    }
    if (request !== loads.current) return;
    if (problem) setFolderProblem(problem);
    else settingsFolder.value = folder;
    setLoading(false);
  }
  const pending = typed.trim() !== cwd;
  // Which folder to open with is known: drawn before that, a section would be replaced, and the focus in it lost.
  const settled = recent !== undefined || !!cwd;
  return (
    <div id="settings">
      <h2>{section === "general" ? "Settings" : SETTINGS_SECTIONS.find(({ id }) => id === section)!.label}</h2>
      {section !== "appearance" && section !== "network" && <>
      <form
        class="settings-folder"
        aria-busy={loading}
        onSubmit={(event) => {
          event.preventDefault();
          void load(typed.trim());
        }}
      >
        <label for="settings-folder">Project folder</label>{" "}
        <input id="settings-folder" list="settings-recent-folders" size={60} value={typed}
          onInput={(event) => { setTyped(event.currentTarget.value); setFolderProblem(undefined); }} />
        <datalist id="settings-recent-folders">
          {recent?.map((folder) => (
            <option value={folder} />
          ))}
        </datalist>{" "}
        {canPickFolder() && <button type="button" disabled={loading} onClick={async () => {
          const folder = await pickFolder("Project folder", typed || undefined);
          if (folder) { setTyped(folder); await load(folder); }
        }}>Browse…</button>}
        <button type="submit">Load</button>
        <span class="muted" role="status"> {loading ? "Loading…" : pending ? (cwd ? `Showing ${cwd}. Load to switch folders` : "Load to switch folders") : cwd ? "Project loaded" : "User settings only"}</span>
        {folderProblem && <p class="error" role="alert">{folderProblem}</p>}
      </form>
      {cwd && <p class="facts">
        Values marked <Source layer="project" /> override your settings for new sessions in this folder.
      </p>}
      </>}
      {section !== "general" && <form class="settings-search" onSubmit={event => {
        event.preventDefault();
        settingsSection.value = "general";
      }}>
        <input type="search" aria-label="Search settings" placeholder="Search all settings" value={search}
          onInput={event => setSearch(event.currentTarget.value)}
          onKeyDown={event => { if (event.key === "Escape" && search) { event.preventDefault(); event.stopPropagation(); setSearch(""); } }} />
        <button type="submit">Find settings</button>
      </form>}
      {!settled && section !== "appearance" && section !== "network" && <Loading />}
      {settled && section === "general" && <General key={cwd} cwd={cwd} search={search} setSearch={setSearch} jump={setJump} />}
      {section === "appearance" && <Appearance />}
      {settled && section === "prompts" && <Prompts key={cwd} cwd={cwd} />}
      {settled && section === "permissions" && <Permissions key={cwd} cwd={cwd} />}
      {settled && section === "extensions" && <Extensions key={cwd} cwd={cwd} />}
      {settled && section === "skills" && <Skills key={cwd} cwd={cwd} />}
      {settled && section === "mcp" && <Mcp key={cwd} cwd={cwd} />}
      {settled && section === "memory" && <Memory key={cwd} cwd={cwd} />}
      {section === "network" && <Network />}
    </div>
  );
}

// ---------------------------------------------------------------- General

type SettingRow = {
  key: string;
  value: unknown;
  source: "default" | "user" | "project";
  layers: { default: unknown; user?: unknown; project?: unknown };
  input: { kind: "choice"; choices: unknown[] } | { kind: "text" } | { kind: "json" };
};

const settingNames: Record<string, string> = {
  "desktop.graphics": "Reply rendering", "desktop.autoCollapseOutput": "Keep command output closed", "desktop.suggestions": "Suggest the next message", "models.auto": "Automatic model selection",
  "contextPolicy": "Context savings", "contextCap": "Usable context",
  "handoff.autoContinue": "Continue automatically", "handoff.contextShare": "Handoff threshold",
  "handoff.autoContinueLimit": "Automatic handoff limit", "thinking": "Thinking level", "adaptiveThinking": "Boost thinking after a failed required check",
  "updates.check": "Check for updates", "shell": "Command shell", "workers.maxPerRun": "Workers per run",
  "workers.enabled": "Allow delegation", "worktrees.setup": "New worktree setup command", "worktrees.setupTimeoutSeconds": "Worktree setup time limit (seconds)","memory.integrity": "Memory Integrity", "memory.recall": "Recall memories", "memory.recallCount": "Memories per request",
  "history.summarise": "Deep context compression", "record.requestDeltas": "Smaller session records",
  "budgets.session": "Session budget", "budgets.tree": "Team budget", "budgets.day": "Daily budget", "budgets.month": "Monthly budget",
  "permissionLevel": "Default permissions", "provider": "Default provider", "model": "Default model",
  "projectFolder": "Default project folder", "sandbox": "Keep commands inside the project", "tools.web_search": "Web search",
};
function settingName(key: string) {
  if (settingNames[key]) return settingNames[key]!;
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll(".", " · ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const savingsKeys = new Set(["contextPolicy", "history.summarise"]);
const fileOnly = /^(?:masking\.|history\.(?:keep|contextShare)$|summarisers$|tools\.(?:result_search|interface)$)/;

function saveSetting(cwd: string, key: string, layer: "user" | "project", body: Record<string, unknown>) {
  return post("/api/config", { key, layer, ...(cwd ? { cwd } : {}), ...body });
}

function SavingsControls({ policy, deep, cwd, onSaved, expand }: {
  policy: SettingRow; deep: SettingRow; cwd: string; onSaved: (view: any) => void; expand: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [project, setProject] = useState(false);
  const enabled = policy.value !== "full";
  const save = async (row: SettingRow, layer: "user" | "project", value?: unknown) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      onSaved(await saveSetting(cwd, row.key, layer, value === undefined ? { clear: true } : { value }));
    } catch (e) { setError(messageOf(e)); }
    finally { setSaving(false); }
  };
  function flag(row: SettingRow, on: boolean, help: string, paused = false) {
    const layer = cwd && (project || row.source === "project") ? "project" : "user";
    const label = settingName(row.key);
    return <div class="savings-flag">
      <div><strong>{label}</strong>
        {row.source === "project" && <> <Source layer="project" /></>}
        <p class="setting-help">{help}</p>
      </div>
      <Switch label={label} on={on} disabled={saving || paused}
        onChange={next => save(row, layer, row === policy ? (next ? "maximum" : "full") : next)} />
    </div>;
  }
  return <section class="savings-settings" aria-label="Context preferences">
    {flag(policy, enabled, enabled ? "Reduce repeated text and long tool results in new sessions."
      : "Turn on to use Maximum for new sessions. Reset below to inherit your configured default.")}
    <details open={expand || advanced} onToggle={e => { if (!expand) setAdvanced(e.currentTarget.open); }}>
      <summary>Advanced</summary>
      {flag(deep, enabled && deep.value === true, enabled
        ? "Summarize older turns in long sessions. This experimental option can lose details."
        : "Turn on context savings to use this option. Your preference is retained.", !enabled)}
      <div class="setting-actions">
        {cwd && <label><input type="checkbox" checked={project} disabled={saving}
          onChange={e => setProject(e.currentTarget.checked)} /> Save new overrides for this project</label>}
        {[policy, deep].map(row => {
          const layer = row.source;
          return layer === "default" ? null : <button class="small" type="button" disabled={saving}
            onClick={() => save(row, layer)}>Reset {settingName(row.key).toLowerCase()} ({layer})</button>;
        })}
      </div>
    </details>
    {error && <p role="alert" class="error">{error}</p>}
  </section>;
}

const everyday = new Set(["desktop.suggestions", "provider", "model", "thinking", "permissionLevel", "projectFolder", "sandbox", "contextPolicy", "handoff.autoContinue", "updates.check"]);
function settingGroup(key: string) {
  if (/^(provider$|model$|models\.|thinking$|adaptiveThinking$|desktop\.|permissionLevel$|projectFolder$|sandbox$|shell$|updates\.)/.test(key)) return "Defaults";
  if (/^(context|handoff\.|history\.|memory\.|masking\.|summarisers)/.test(key)) return "Context";
  if (/^(tools\.|code\.|browser\.|search\.|extensions\.|skills\.|mcp\.)/.test(key)) return "Tools";
  if (/^(budgets\.|warnings\.)/.test(key)) return "Limits";
  return "Automation";
}

/** A control inside another section that search goes straight to: its switch, by the item's name. */
type NestedItem = { label: string; section: Exclude<typeof settingsSection.value, "general">; selector: string };

/** The most nested items one search lists, so a broad word ("skill") stays a short list. */
const NESTED_LIMIT = 8;

const switchFor = (label: string) => `[role="switch"][aria-label="${label.replace(/["\\]/g, "\\$&")}"]`;

/**
 * The skills, MCP servers and extensions, by name only, read once a search starts. Never their
 * descriptions, commands, URLs or arguments: those can hold tokens, and search must not find them.
 */
function useNestedItems(cwd: string, active: boolean): NestedItem[] {
  const [items, setItems] = useState<NestedItem[]>();
  useEffect(() => {
    if (!active || items) return;
    let live = true;
    const names = (path: string, list: string) => api(path + query(cwd)).then(
      (view: any) => ((view?.[list] ?? []) as { name: string }[]).map((entry) => entry.name), () => [] as string[]);
    void Promise.all([names("/api/settings/skills", "skills"), names("/api/settings/mcp", "servers"), names("/api/settings/extensions", "extensions")])
      .then(([skills, servers, extensions]) => {
        if (!live) return;
        setItems([
          ...skills.map((name) => ({ label: `skill ${name}`, section: "skills" as const, selector: switchFor(`Skill ${name}`) })),
          ...servers.map((name) => ({ label: `MCP server ${name}`, section: "mcp" as const, selector: switchFor(`MCP server ${name}`) })),
          ...extensions.map((name) => ({ label: `extension ${name}`, section: "extensions" as const, selector: switchFor(`Extension ${name}`) })),
        ]);
      });
    return () => { live = false; };
  }, [active, items, cwd]);
  return items ?? [];
}

function General({ cwd, search, setSearch, jump }: { cwd: string; search: string; setSearch: (value:string) => void; jump: (selector:string) => void }) {
  const [group, setGroup] = useState("Everyday");
  const config = useFresh<any>(`/api/config${query(cwd)}`);
  const nested = useNestedItems(cwd, !!search.trim());
  if (config.error) return <ErrorLine message={config.error} />;
  if (!config.data) return <Loading />;
  const view = config.data;
  const overrides = (view.settings as SettingRow[]).filter(row => row.source === "project" && fileOnly.test(row.key));
  // Appearance has its own section.
  // The permission level is no choice here (ADR-0032); one a file sets is listed, so it can be cleared.
  const rows = (view.settings as SettingRow[]).filter(row => !fileOnly.test(row.key) && (row.key !== "permissionLevel" || row.source !== "default" || row.layers.user !== undefined) && row.key !== "desktop.zoom" && !row.key.startsWith("desktop.appearance."));
  const words = search.toLowerCase().trim().split(/\s+/);
  // Keep hidden rows mounted so filtering never drops an unfinished edit.
  const matches = new Set(rows.filter(row => {
    if (!search.trim()) {
      if (group === "Everyday") return everyday.has(row.key);
      if (group === "Custom") return row.source !== "default";
      if (group !== "All") return settingGroup(row.key) === group;
    }
    const name = (settingGroup(row.key) + " " + settingName(row.key) + " " + row.key + (row.key === "desktop.graphics" ? " rendering smooth streaming system default" : "")).toLowerCase();
    return words.every(word => name.includes(word));
  }));
  const policy = rows.find(row => row.key === "contextPolicy");
  const deep = rows.find(row => row.key === "history.summarise");
  const showFlags = (policy && matches.has(policy)) || (deep && matches.has(deep));
  const count = matches.size;
  const sections = search.trim() ? SETTINGS_SECTIONS.filter(({id, label}) => id !== "general" &&
    words.every(word => (label.toLowerCase() + " " + SECTION_WORDS[id]).includes(word))) : [];
  const showProviders = search.trim() && words.every(word => "providers login log in accounts api key credentials authentication sign in models".includes(word));
  const items = search.trim() ? nested.filter(item => words.every(word => item.label.toLowerCase().includes(word))).slice(0, NESTED_LIMIT) : [];
  const links = sections.length + Number(!!showProviders) + items.length;
  return (
    <section id="settings-general" aria-label="General">
      {view.notices.map((notice: string) => (
        <p class="notice">{sentence(notice)}</p>
      ))}
      <div class="settings-search">
        <input type="search" aria-label="Search settings" placeholder="Search all settings" value={search}
          onInput={event => setSearch(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Escape" && search) { event.preventDefault(); event.stopPropagation(); setSearch(""); }
            // Down to the first result: a link, else the first matching setting's control.
            if (event.key === "ArrowDown" && search.trim()) {
              const first = document.querySelector<HTMLElement>('#settings-general [aria-label="Matching sections"] button, #settings-table tr:not([hidden]) .change-value');
              if (first) { event.preventDefault(); first.focus(); }
            }
          }} />
        {search ? <button type="button" onClick={() => setSearch("")}>Clear search</button>
          : <select aria-label="Show settings" value={group} onChange={event => setGroup(event.currentTarget.value)}>
            {["Everyday", "Defaults", "Context", "Tools", "Automation", "Limits", "Custom", "All"].map(label => <option key={label}>{label}</option>)}
          </select>}
        <span role="status" class="muted">{count === rows.length ? count + " settings" : count + " of " + rows.length}{links > 0 && " · Links: " + links}</span>
      </div>
      <details class="config-paths"><summary>Configuration files</summary>
      <p class="settings-file">
        Your file: <FilePath path={view.files.user} exists={view.exists.user} />
      </p>
      {view.files.project && (
        <p class="settings-file">
          The project's file: <FilePath path={view.files.project} exists={view.exists.project} />
        </p>
      )}
      {overrides.length > 0 && <div class="context-overrides">
        <p><Source layer="project" /> Context overrides from the project file</p>
        {overrides.map(row => <p key={row.key}><code>{row.key}</code> · {shown(row.value)}</p>)}
      </div>}
      </details>
      {links > 0 && <div class="settings-sections" role="group" aria-label="Matching sections">
        {showProviders && <button onClick={() => go({ view: "providers" })}>Open Providers</button>}
        {sections.map(({ id, label }) => <button key={id} onClick={() => {
          const refresh = words.some(word => word.startsWith("ref"));
          if (id === "memory" && words.some(word => word.startsWith("search"))) jump("#memory-search");
          else if (refresh && (id === "mcp" || id === "skills")) jump("#refresh-" + id);
          else if (words.includes("write")) jump("#write-to");
          settingsSection.value = id;
        }}>Open {label}</button>)}
        {items.map(item => <button key={item.label} onClick={() => { jump(item.selector); settingsSection.value = item.section; }}>Go to {item.label}</button>)}
      </div>}
      {links === 0 && count === 0 && <p>{search.trim() ? "No matching settings. Try “graphics” or “budget”." : "No custom settings yet. Values you change will appear here."}</p>}
      {showFlags && policy && deep && <SavingsControls key={cwd} policy={policy} deep={deep} cwd={cwd} onSaved={config.set}
        expand={!!search.trim() && matches.has(deep)} />}
      <table id="settings-table" aria-label="General settings" hidden={![...matches].some(row => !savingsKeys.has(row.key))}>
        <thead>
          <tr>
            <th>Setting</th>
            <th>In effect</th>
            <th>From</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.filter(row => !savingsKeys.has(row.key)).map(row => (
            <Row key={row.key} row={row} cwd={cwd} onSaved={config.set} hidden={!matches.has(row)} active={view.windowGraphics} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

function optionName(key: string, value: unknown): string {
  if (key === "desktop.autoCollapseOutput" || key === "sandbox") return value ? "On" : "Off";
  if (key === "projectFolder" && value === null) return "Quartermaster in your Documents";
  if (key === "desktop.graphics") return value === "smooth" ? "Smooth streaming" : "System default";
  return shown(value);
}

function draftOf(row: SettingRow) {
  if (row.input.kind === "text") return row.value === null ? "" : String(row.value);
  return JSON.stringify(row.value);
}

function Row({ row, cwd, onSaved, hidden, active }: {
  row: SettingRow; cwd: string; onSaved: (view: any) => void; hidden: boolean; active?: string;
}) {
  const personal = row.key === "memory.integrity" || row.key === "models.auto" || row.key === "projectFolder" || row.key === "sandbox" || row.key.startsWith("desktop.");
  const [draft, setDraft] = useState(() => draftOf(row));
  const [layer, setLayer] = useState<"user" | "project">(row.source === "project" && cwd ? "project" : "user");
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const busy = useRef(false);
  const queued = useRef<Record<string, unknown> | undefined>(undefined);
  // A choice saves as it is made; one made while another saves goes next, so the last one made is the one kept.
  const picks = row.input.kind === "choice" ? row.input.choices : undefined;
  const toggles = picks?.length === 2 && picks.includes(true) && picks.includes(false);
  const send = async (body: Record<string, unknown>) => {
    if (busy.current) { if (picks) queued.current = body; return; }
    busy.current = true;
    setSaving(true);
    setProblem(undefined);
    setNotice("");
    try {
      const view = await saveSetting(cwd, row.key, layer, body);
      const updated = (view.settings as SettingRow[]).find(item => item.key === row.key)!;
      if (row.key === "desktop.autoCollapseOutput") autoCollapseOutput.value = updated.value === true;
      if (body.clear || (picks && !queued.current)) setDraft(draftOf(updated));
      setNotice(body.clear ? "Cleared" : layer === "user" && updated.source === "project" ? "Saved. Project value takes precedence." : "Saved");
      onSaved(view);
    } catch (error) {
      setProblem(messageOf(error));
      if (picks && !queued.current) setDraft(draftOf(row));
    } finally {
      busy.current = false;
      setSaving(false);
      const next = queued.current;
      queued.current = undefined;
      if (next) void send(next);
    }
  };
  const pick = (value: unknown) => { setDraft(JSON.stringify(value)); void send({ layer, value }); };
  const changeDraft = (value: string) => { setDraft(value); setProblem(undefined); setNotice(""); };
  const set = () => {
    if (saving) return;
    let value: unknown;
    if (row.input.kind === "text") value = draft.trim() === "" ? null : draft.trim();
    else {
      try {
        value = JSON.parse(draft);
      } catch {
        setProblem('Use valid JSON, such as 0.8, true, "text" or {"USD": 1}.');
        return;
      }
    }
    void send({ value });
  };
  const clear = (from: "user" | "project") => void send({ layer: from, clear: true });
  const label = settingName(row.key);
  return (
    <tr hidden={hidden} data-key={row.key} class={row.source === "project" ? "from-project" : undefined}>
      <td>
        <strong class="setting-name" title={row.key}>{settingName(row.key)}</strong>
      </td>
      <td class="value">{!picks && optionName(row.key, row.value)}</td>
      <td>
        <Source layer={row.source} />
      </td>
      <td class="change">
        <div class="setting-editor">
          {toggles ? (
            <Switch label={settingName(row.key)} on={draft === "true"} onChange={pick} />
          ) : picks ? (
            <select class="change-value" aria-describedby={row.key === "desktop.graphics" ? "graphics-hint" : undefined}
              aria-label={label} value={draft} onChange={(event) => pick(JSON.parse(event.currentTarget.value))}>
              {picks.map((choice) => (
                <option value={JSON.stringify(choice)}>{optionName(row.key, choice)}</option>
              ))}
            </select>
          ) : (
            <input class="change-value" disabled={saving} aria-label={label} value={draft} onInput={(event) => changeDraft(event.currentTarget.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); set(); } }} />
          )}
          {cwd && !personal && (
            <select disabled={saving} class="change-layer" aria-label={`Where ${settingName(row.key)} is saved`} value={layer}
              onChange={(event) => { setLayer(event.currentTarget.value as "user" | "project"); setNotice(""); }}>
              <option value="user">in your file</option>
              <option value="project">in the project's file</option>
            </select>
          )}
          {!picks && <button type="button" aria-disabled={saving} aria-description={settingName(row.key)} class={draft !== draftOf(row) ? "changed-value" : undefined} onClick={set}>{saving ? "Saving…" : "Set"}</button>}
        </div>
        <div class="setting-actions">
          {row.layers.user !== undefined && (
            <button type="button" aria-disabled={saving} onClick={() => clear("user")} title={`Yours · ${shown(row.layers.user)}`}>Clear yours</button>
          )}
          {row.layers.project !== undefined && (
            <button type="button" aria-disabled={saving} onClick={() => clear("project")} title={`Project · ${shown(row.layers.project)}`}>Clear the project's</button>
          )}
          {notice && <span role="status" class="muted">{notice}</span>}
        </div>
        {row.key === "memory.integrity" && <p class="setting-help">Only automatically use locally verified, current memories without conflicts. Verify notes in Memory. Proposals require review, even with auto-apply on. Start a new session to apply.</p>}
        {row.key === "projectFolder" && <p class="setting-help">Where a new session works until you choose a project. Give a full path. The folder is made when a session first starts there.</p>}
        {row.key === "sandbox" && <p class="setting-help">Windows refuses a command that tries to change files outside the project. It can still read them and go online. The first command in a large project waits some seconds while its folder is set up. Git Bash can’t be the shell, and Git hooks may fail. Applies to sessions you start or continue from now on.</p>}
        {row.key === "adaptiveThinking" && <p class="setting-help">Use one higher supported level for the turn receiving a new required check failure. May cost more. Off stays off.</p>}
        {row.key === "desktop.suggestions" && <p class="setting-help">After a reply, shows a likely next message in the empty message box. Tab uses it. Each one is a small extra request to your model.</p>}
        {row.key === "desktop.autoCollapseOutput" && <p class="setting-help">Click a command to see it and its output. Off, output shows under each command as it runs, and stays.</p>}
        {row.key === "desktop.graphics" && (
          <p id="graphics-hint" class="setting-help">
            {active === "external" ? "WebView2 launch options control this window." :
              active && active !== row.value ? "Close and reopen Quartermaster to apply this change." :
              "Applies on desktop restart."}
            {" "}Smooth streaming reveals replies gradually unless reduced motion is on. Choose System default for immediate updates.
          </p>
        )}
        {row.key === "models.auto" && <p class="setting-help">Approve models and matching evaluation IDs here. Turn on Auto from the model menu for each session.</p>}
        {problem && (
          <p class="error" role="alert">
            {problem}
          </p>
        )}
      </td>
    </tr>
  );
}


// ---------------------------------------------------------------- Prompts

function Prompts({ cwd }: { cwd: string }) {
  const preview = useFresh<any>(cwd ? `/api/prompts/preview${query(cwd)}` : undefined);
  const [problem, setProblem] = useState<string>();
  if (!cwd) return <p>Choose a project folder above to see what a new session there would be sent.</p>;
  if (preview.error) return <ErrorLine message={preview.error} />;
  if (!preview.data) return <Loading />;
  const p = preview.data;
  const copy = (name: string, layer: "user" | "project") =>
    post("/api/prompts/copy", { name, layer, cwd }).then(
      () => {
        setProblem(undefined);
        preview.reload();
      },
      (error) => setProblem(messageOf(error)),
    );
  return (
    <section id="settings-prompts" aria-label="Prompts">
      <p class="facts">
        What a new session in <code>{p.cwd}</code> would be sent, exactly, as of now.
      </p>
      {p.notices.map((notice: string) => (
        <p class="notice">{sentence(notice)}</p>
      ))}
      <h3>System prompt</h3>
      <ul class="prompt-parts">
        <li>
          Selected base: <code>{p.system.name}</code> <PromptSource source={p.system} />
        </li>
        {p.persona && <li><code>{p.persona.name}</code> <PromptSource source={p.persona} /></li>}
        {p.skillsHeading && <li><code>{p.skillsHeading.name}</code> <PromptSource source={p.skillsHeading} /></li>}
        {p.appendSystem.map((part: any) => (
          <li>
            <code>{part.name}</code> <PromptSource source={part} />
          </li>
        ))}
        {p.instructions.map((file: any) => (
          <li class={file.layer === "folder" ? "from-project" : undefined}>
            instructions <Source layer={file.layer === "folder" ? "project" : "user"} /> <FilePath path={file.path} />
          </li>
        ))}

      </ul>
      <pre id="preview-system" tabIndex={0} role="region" aria-label="System prompt">{p.systemPrompt}</pre>
      <PromptParts preview={p} />
      <h3>Tool definitions</h3>
      {p.tools.map((tool: any) => (
        <div class="tool-preview" data-tool={tool.name}>
          <h4>
            {tool.name} <PromptSource source={p.toolSources[tool.name]} />
          </h4>
          <pre class="tool-definition" tabIndex={0} role="region" aria-label={`Definition of ${tool.name}`}>{JSON.stringify(tool, null, 2)}</pre>
        </div>
      ))}
      <h3>Prompt files</h3>
      <p class="facts">Copy a built-in file to edit it. To change only the role or the heading above the built-in skill catalogue, copy PERSONA.md or SKILLS-HEADING.md. A copy of SYSTEM.md replaces the whole built-in composition: include {"{{skills}}"}, {"{{instructions}}"}, or {"{{memory}}"} where you want those fragments. {"{{persona}}"} stays literal in custom files.</p>
      {problem && <ErrorLine message={problem} />}
      <table id="prompt-files" class="settings-data">
        <thead>
          <tr>
            <th>File</th>
            <th>From</th>
            <th>Copy the built-in</th>
          </tr>
        </thead>
        <tbody>
          {p.files.map((file: any) => (
            <tr data-prompt={file.name} class={file.layer === "project" ? "from-project" : undefined}>
              <td>
                <code>{file.name}</code>
              </td>
              <td data-caption="Source">
                <PromptSource source={file} />
              </td>
              <td data-caption="Copy built-in file">
                <button type="button" disabled={file.user.exists} title={file.user.path} onClick={() => copy(file.name, "user")}>
                  To yours
                </button>{" "}
                <button type="button" disabled={file.project.exists} title={file.project.path} onClick={() => copy(file.name, "project")}>
                  To the project's
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * The parts of a new session's first request that milestone five added
 * (ticket 11), each labelled with its source: the skills `{{skills}}` lists,
 * the memories `{{memory}}` lists and pins, and what `tool_search`'s
 * catalogue line says is behind the lookup.
 */
function PromptParts({ preview: p }: { preview: any }) {
  return (
    <>
      <h3>Skills catalogue</h3>
      {!p.skills.some((skill: any) => skill.sent) ? (
        <p class="muted">No skill entries in this prompt.</p>
      ) : (
        <ul class="prompt-parts" id="preview-skills">
          {p.skills.filter((skill: any) => skill.sent).map((skill: any) => (
            <li data-skill={skill.name} class={skill.layer === "project" ? "from-project" : undefined}>
              <code>{skill.name}</code> <Source layer={skill.layer} />{" "}
              <FilePath path={skill.path} />
            </li>
          ))}
        </ul>
      )}
      <h3>Startup memory</h3>
      {!p.memory.text ? (
        <p class="muted">No memory entries in this prompt. Search and recall can still use available memories.</p>
      ) : (
        <ul class="prompt-parts" id="preview-memory">
          {p.memory.index.map((memory: any) => (
            <li data-memory={memory.id} class={memory.layer === "project" ? "from-project" : undefined}>
              <code>{memory.id}</code> <Source layer={memory.layer} />{" "}
              {p.memory.pinned.some((pinned: any) => pinned.id === memory.id && pinned.layer === memory.layer) && <span class="source pinned">pinned: text in full</span>}
            </li>
          ))}
        </ul>
      )}
      <h3>
        Behind the lookup <code class="placeholder">tool_search</code>
      </h3>
      {p.catalogue === null ? (
        <p class="muted">Nothing is behind the lookup, so tool_search and use_tool are not sent.</p>
      ) : (
        <>
          <ul class="prompt-parts" id="preview-catalogue">
            {p.catalogue.sources.map((entry: any) => (
              <li data-source={entry.source}>
                <strong>{entry.source}</strong>{" "}
                <span class="source">{entry.by === undefined ? "built-in" : entry.by === entry.source ? "extension" : `${entry.by} extension`}</span>{" "}
                {entry.tools.length} {entry.tools.length === 1 ? "tool" : "tools"}: <code>{entry.tools.join(", ")}</code>
              </li>
            ))}
            {p.catalogue.late.map((entry: any) => (
              <li data-source={entry.source}>
                <strong>{entry.source}</strong> <span class="source">{`${entry.by} extension`}</span> <span class="muted">tools not listed yet: the first search lists them</span>
              </li>
            ))}
          </ul>
          <pre id="preview-catalogue-text">{p.catalogue.text}</pre>
        </>
      )}
    </>
  );
}

function PromptSource({ source }: { source: { source: string; layer: string } }) {
  return (
    <span class="prompt-source">
      <Source layer={source.layer} /> {source.layer !== "builtin" && <FilePath path={source.source} />}
    </span>
  );
}

// ------------------------------------------------------------ Permissions

function Permissions({ cwd }: { cwd: string }) {
  const rules = useFresh<any>(`/api/permission-rules${query(cwd)}`);
  const [problem, setProblem] = useState<string>();
  if (rules.error) return <ErrorLine message={rules.error} />;
  if (!rules.data) return <Loading />;
  const view = rules.data;
  const remove = (rule: any) =>
    api("/api/permission-rules", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool: rule.tool, ...(rule.prefix !== undefined ? { prefix: rule.prefix } : {}), source: rule.source, ...(cwd ? { cwd } : {}) }),
    }).then(
      (next) => {
        setProblem(undefined);
        rules.set(next);
      },
      (error) => setProblem(messageOf(error)),
    );
  return (
    <section id="settings-permissions" aria-label="Permissions">
      <p class="facts">Calls these rules allow run without asking. A rule is added by answering "always" to a permission prompt.</p>
      <p>
        Your rules: <FilePath path={view.files.user} />
      </p>
      {view.files.project && (
        <p>
          The project's rules: <FilePath path={view.files.project} />
        </p>
      )}
      {problem && <ErrorLine message={problem} />}
      {view.rules.length === 0 ? (
        <p role="status">No "always allow" rules.</p>
      ) : (
        <table id="permission-rules" class="settings-data">
          <thead>
            <tr>
              <th>Tool</th>
              <th>Commands starting with</th>
              <th>From</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {view.rules.map((rule: any) => (
              <tr class={rule.source === "project" ? "from-project" : undefined} data-tool={rule.tool}>
                <td>{rule.tool}</td>
                <td data-caption="Commands starting with">{rule.prefix === undefined ? <span class="muted">any</span> : <code>{rule.prefix}</code>}</td>
                <td data-caption="Source">
                  <Source layer={rule.source} />
                </td>
                <td>
                  <button type="button" onClick={() => remove(rule)} aria-label={`Remove ${rule.source} rule ${rule.tool}${rule.prefix !== undefined ? ` ${rule.prefix}` : ""}`}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Network

function Network() {
  const first = useFresh<any>("/api/network");
  const [older, setOlder] = useState<{ entries: any[]; next: number | null }>();
  const [problem, setProblem] = useState<string>();
  if (first.error) return <ErrorLine message={first.error} />;
  if (!first.data) return <Loading />;
  const entries = [...first.data.entries, ...(older?.entries ?? [])];
  const next = older ? older.next : first.data.next;
  const more = () =>
    api(`/api/network?before=${next}`).then(
      (page) => setOlder({ entries: [...(older?.entries ?? []), ...page.entries], next: page.next }),
      (error) => setProblem(messageOf(error)),
    );
  return (
    <section id="settings-network" aria-label="Network">
      <p class="facts">Every call Quartermaster makes to a provider that is not a model request (logins, token renewals, model listings), newest first. Model requests are in the session records.</p>
      {problem && <ErrorLine message={problem} />}
      {entries.length === 0 ? (
        <p role="status">No calls logged yet.</p>
      ) : (
        <table id="network-log" class="settings-data">
          <thead>
            <tr>
              <th>When</th>
              <th>Provider</th>
              <th>For</th>
              <th>Call</th>
              <th>Answer</th>
              <th class="num">Time</th>
              <th class="num">Bytes</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr data-id={entry.id} class={entry.error ? "failed" : undefined}>
                <td data-caption="When">{entry.time.slice(0, 19).replace("T", " ")}</td>
                <td data-caption="Provider">{entry.provider}</td>
                <td data-caption="Purpose">{entry.feature}</td>
                <td data-caption="Call" class="call">
                  {entry.method} {entry.url}
                </td>
                <td data-caption="Response">{entry.error ? `${entry.status ?? ""} ${entry.error}`.trim() : entry.status}</td>
                <td data-caption="Time" class="num">{entry.durationMs} ms</td>
                <td data-caption="Bytes" class="num">{entry.bytes ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {next !== null && (
        <button type="button" onClick={more}>
          Older calls
        </button>
      )}
    </section>
  );
}
