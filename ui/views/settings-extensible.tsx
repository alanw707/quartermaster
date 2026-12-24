/**
 * Settings' tabs of milestone five (ticket 11): Extensions, Skills, MCP and
 * Memory. Each item shows where it comes from (built-in, user or project) and
 * has an on/off switch. A switch puts the item's name in, or takes it out of,
 * a list in a config file (`extensions.off`, `skills.off`, `mcp.off`,
 * `tools.core`) through the core, exactly as editing the file would; which
 * file is chosen once per tab. Memory edits go through the core, which
 * refreshes the index; a delete moves the file to `memory/.deleted/`. Each
 * memory shows its provenance in columns (milestone thirteen): the sessions it
 * came from, approved, verified, the sessions it reached, and its flags (may
 * be stale, in conflict), with Approve, Verify and Retire.
 * Nothing is kept here: each tab reads afresh whenever it is shown.
 */
import { useState } from "preact/hooks";
import { post } from "../api.ts";
import { messageOf } from "../format.ts";
import { ErrorLine, FilePath, Source, useFresh } from "../components/settings-parts.tsx";
import { RefreshSkills } from "./refresh-skills.tsx";
import { SessionLink } from "../components/common.tsx";

const query = (cwd: string) => (cwd ? `?cwd=${encodeURIComponent(cwd)}` : "");

type Layer = "user" | "project";
type ListKey = "extensions.off" | "skills.off" | "skills.alwaysOn" | "mcp.off" | "tools.core";

/**
 * An on/off switch: a button with the `switch` role, so Space and Enter
 * toggle it and a screen reader says whether it is on. `label` names what it
 * switches; the visible text says the state.
 */
export function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" class="switch" aria-checked={on ? "true" : "false"} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}>
      <span class="switch-track" aria-hidden="true" />
      <span class="switch-text">{on ? "on" : "off"}</span>
    </button>
  );
}

/** Which file a tab's switches write to, and the call that writes one. */
function useWriter(cwd: string, reload: () => void) {
  const [layer, setLayer] = useState<Layer>("user");
  const [said, setSaid] = useState<{ text: string; error: boolean }>();
  const write = (key: ListKey, name: string, included: boolean) =>
    post("/api/settings/list", { key, name, included, layer, ...(cwd ? { cwd } : {}) }).then(
      (answer) => {
        setSaid(answer.notice ? { text: answer.notice, error: false } : undefined);
        reload();
      },
      (error) => setSaid({ text: messageOf(error), error: true }),
    );
  const chooser = (
    <p class="write-to">
      <label for="write-to">Switches write to</label>{" "}
      <select id="write-to" value={layer} onChange={(event) => setLayer(event.currentTarget.value as Layer)}>
        <option value="user">your config.json</option>
        {cwd && <option value="project">the project's config.json</option>}
      </select>
      {said && (said.error ? <ErrorLine message={said.text} /> : <span class="notice"> {said.text}</span>)}
    </p>
  );
  return { write, chooser };
}

const LIST_LABELS: Record<ListKey, string> = {
  "extensions.off": "Turned off", "skills.off": "Turned off", "mcp.off": "Turned off",
  "skills.alwaysOn": "Always on", "tools.core": "Tools sent in full",
};

/** A list setting in effect, and where it came from; its name in the config file on hover. */
function ListLine({ name, list }: { name: ListKey; list: { value: string[]; source: string } }) {
  return (
    <p class="facts" data-list={name} title={name}>
      {LIST_LABELS[name]}: {list.value.length > 0 ? list.value.join(", ") : <span class="muted">none</span>} {list.source !== "default" && <Source layer={list.source} />}
    </p>
  );
}

// ------------------------------------------------------------- Extensions

export function Extensions({ cwd }: { cwd: string }) {
  const view = useFresh<any>(`/api/settings/extensions${query(cwd)}`, { keepOnReload: true });
  const { write, chooser } = useWriter(cwd, view.reload);
  if (view.error) return <ErrorLine message={view.error} />;
  if (!view.data) return <p class="muted">Loading…</p>;
  const v = view.data;
  return (
    <section id="settings-extensions" aria-label="Extensions">
      <p class="facts">
        Extensions load when a session starts. A tool switched on under “Sent in full” goes with every request; the model searches for the others when it needs them.
      </p>
      <p>
        Your extensions: <code>{v.folders.user}</code>
        {v.folders.project && (
          <>
            {" "}
            · the project's: <code>{v.folders.project}</code>
          </>
        )}
      </p>
      {chooser}
      <ListLine name="extensions.off" list={v.off} />
      <ListLine name="tools.core" list={v.core} />
      {v.extensions.length === 0 ? (
        <p role="status">No extensions.</p>
      ) : (
        <ul class="settings-items">
          {v.extensions.map((e: any) => (
            <li class={`settings-item${e.layer === "project" ? " from-project" : ""}${e.on ? "" : " off"}`} data-extension={e.name}>
              <div class="settings-item-head">
                <Switch on={e.on} label={`Extension ${e.name}`} onChange={(on) => write("extensions.off", e.name, !on)} />
                <strong>{e.name}</strong> <Source layer={e.layer} />
                {e.layer === "builtin" ? <span class="muted"> built into qm</span> : <FilePath path={e.path} />}
              </div>
              {e.error && <ErrorLine message={e.error} />}
              {e.tools.length > 0 && (
                <table class="settings-data settings-tools">
                  <thead>
                    <tr>
                      <th>Tool</th>
                      <th>Sent</th>
                      <th>Asks first</th>
                      <th>Sent in full</th>
                    </tr>
                  </thead>
                  <tbody>
                    {e.tools.map((t: any) => (
                      <tr data-tool={t.name}>
                        <td>
                          <code>{t.name}</code>
                          <div class="muted">{t.description}</div>
                        </td>
                        <td data-caption="Sent" class="sent">{t.core ? "in full (core)" : `behind the lookup (${t.source})`}</td>
                        <td data-caption="Asks first">{t.readOnly ? "no" : "yes"}</td>
                        <td data-caption="Send in full">
                          <Switch on={t.core} label={`Send ${t.name} in full`} onChange={(on) => write("tools.core", t.name, on)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {e.commands.length > 0 && (
                <ul class="settings-commands">
                  {e.commands.map((c: any) => (
                    <li data-command={c.name}>
                      <code>
                        /{c.name}
                        {c.argument ? ` ${c.argument}` : ""}
                      </code>{" "}
                      <span class="muted">{c.description}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ----------------------------------------------------------------- Skills

/** How a new session meets a skill, as `GET /api/settings/skills` gives each one's `use`. */
const SKILL_USE = { manual: "Command only", discoverable: "Available to model", "always-on": "Always on: loaded in new sessions" } as const;

export function Skills({ cwd }: { cwd: string }) {
  const view = useFresh<any>(`/api/settings/skills${query(cwd)}`, { keepOnReload: true });
  const { write, chooser } = useWriter(cwd, view.reload);
  if (view.error) return <ErrorLine message={view.error} />;
  if (!view.data) return <p class="muted">Loading…</p>;
  const v = view.data;
  return (
    <section id="settings-skills" aria-label="Skills">
      <div class="skills-controls">
        {chooser}
        <RefreshSkills reload={view.reload} />
      </div>
      <details class="skills-folders">
        <summary>Skill folders</summary>
        <ul>{v.folders.map((f: { path: string }) => <li key={f.path}><code>{f.path}</code></li>)}</ul>
      </details>
      <ListLine name="skills.off" list={v.off} />
      <ListLine name="skills.alwaysOn" list={v.alwaysOn} />
      {v.notices.map((notice: string) => (
        <p class="notice">{notice}</p>
      ))}
      {v.skills.length === 0 ? (
        <p role="status">No skills.</p>
      ) : (
        <table id="skills-table" class="settings-data">
          <thead>
            <tr>
              <th>On</th>
              <th>Skill</th>
            </tr>
          </thead>
          <tbody>
            {v.skills.map((s: any) => (
              <tr key={s.name} data-skill={s.name} class={`${s.layer === "project" ? "from-project" : ""}${s.on ? "" : " off"}`.trim() || undefined}>
                <td>
                  <Switch on={s.on} label={`Skill ${s.name}`} onChange={(on) => write("skills.off", s.name, !on)} />
                </td>

                <td>
                  <div class="skill-heading">
                    <code>/{s.name}{s.argumentHint ? " " + s.argumentHint : ""}</code>
                    <Source layer={s.layer} />
                    <span class="skill-use muted">{SKILL_USE[s.use as keyof typeof SKILL_USE] ?? (s.commandOnly ? SKILL_USE.manual : SKILL_USE.discoverable)}</span>
                  </div>
                  <div class="muted">{s.description}</div>
                  <FilePath path={s.path} compact />
                  {/* Only your own skills the model may use can load into every new session (issue #101). */}
                  {s.layer === "user" && !s.commandOnly && (
                    <div class="skill-always-on">
                      Always on{" "}
                      <Switch on={(v.alwaysOn.value as string[]).includes(s.name)} label={`Load skill ${s.name} in every new session`} onChange={(on) => write("skills.alwaysOn", s.name, on)} />
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// -------------------------------------------------------------------- MCP

/** How long ago `time` was, in words. */
function age(time: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(time)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

export function Mcp({ cwd }: { cwd: string }) {
  const view = useFresh<any>(`/api/settings/mcp${query(cwd)}`, { keepOnReload: true });
  const { write, chooser } = useWriter(cwd, view.reload);
  const [refreshing, setRefreshing] = useState<string>();
  const [results, setResults] = useState<{ name: string; ok: boolean; error?: string }[]>([]);
  if (view.error) return <ErrorLine message={view.error} />;
  if (!view.data) return <p class="muted">Loading…</p>;
  const v = view.data;
  const refresh = (name?: string) => {
    setRefreshing(name ?? "*");
    post("/api/settings/mcp/refresh", { ...(cwd ? { cwd } : {}), ...(name ? { name } : {}) }).then(
      (answer) => {
        setResults(answer.results);
        view.set(answer.view);
        setRefreshing(undefined);
      },
      (error) => {
        setResults([{ name: name ?? "all", ok: false, error: messageOf(error) }]);
        setRefreshing(undefined);
      },
    );
  };
  return (
    <section id="settings-mcp" aria-label="MCP">
      <p class="facts">
        Tool search only reads an existing catalogue; it never starts a server. For a new or changed server, use Refresh and then start a fresh session. Refresh starts it
        once to rebuild the catalogue.
      </p>
      <p>
        Your servers: <FilePath path={v.files.user} exists={v.servers.some((s: any) => s.layer === "user")} />
        {v.files.project && (
          <>
            {" "}
            · the project's: <FilePath path={v.files.project} exists={v.servers.some((s: any) => s.layer === "project")} />
          </>
        )}
      </p>
      {chooser}
      <ListLine name="mcp.off" list={v.off} />
      {v.notices.map((notice: string) => (
        <p class="notice">{notice}</p>
      ))}
      {v.servers.length === 0 ? (
        <p role="status">No MCP servers in mcp.json.</p>
      ) : (
        <>
          <p>
            <button id="refresh-mcp" type="button" disabled={refreshing !== undefined} onClick={() => refresh()}>
              {refreshing === "*" ? "Refreshing…" : "Refresh all"}
            </button>
          </p>
          <table id="mcp-table" class="settings-data">
            <thead>
              <tr>
                <th>On</th>
                <th>Server</th>
                <th>From</th>
                <th>Catalogue</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {v.servers.map((s: any) => {
                const result = results.find((r) => r.name === s.name);
                return (
                  <tr data-server={s.name} class={`${s.layer === "project" ? "from-project" : ""}${s.on ? "" : " off"}`.trim() || undefined}>
                    <td>
                      <Switch on={s.on} label={`MCP server ${s.name}`} onChange={(on) => write("mcp.off", s.name, !on)} />
                    </td>
                    <td>
                      <strong>{s.name}</strong> <span class="muted">({s.transport.kind})</span>
                      <div>
                        <code>{s.transport.kind === "stdio" ? s.transport.command : s.transport.url}</code>
                      </div>
                    </td>
                    <td data-caption="Source">
                      <Source layer={s.layer} />
                    </td>
                    <td data-caption="Catalogue" class="catalogue">
                      {s.catalogue ? (
                        <>
                          {s.catalogue.tools} {s.catalogue.tools === 1 ? "tool" : "tools"}, built <time dateTime={s.catalogue.builtAt}>{age(s.catalogue.builtAt)}</time>
                          {s.catalogue.stale && <span class="notice"> (stale: built for another config)</span>}
                        </>
                      ) : (
                        <span class="muted">none yet</span>
                      )}
                      {result && (result.ok ? <div class="ok">refreshed</div> : <ErrorLine message={result.error ?? "failed"} />)}
                    </td>
                    <td>
                      <button type="button" disabled={refreshing !== undefined} onClick={() => refresh(s.name)} aria-label={`Refresh ${s.name}`}>
                        {refreshing === s.name ? "Refreshing…" : "Refresh"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

// ----------------------------------------------------------------- Memory

const TYPES = ["user", "feedback", "project", "reference", "mistake"];

export function Memory({ cwd }: { cwd: string }) {
  const [searched, setSearched] = useState("");
  const [typed, setTyped] = useState("");
  const view = useFresh<any>(`/api/memory${query(cwd)}${searched ? `${cwd ? "&" : "?"}q=${encodeURIComponent(searched)}` : ""}`);
  const [open, setOpen] = useState<string>();
  const [problem, setProblem] = useState<string>();
  if (view.error) return <ErrorLine message={view.error} />;
  if (!view.data) return <p class="muted">Loading…</p>;
  const v = view.data;
  const keyOf = (m: any) => `${m.layer}:${m.id}`;
  const matched: any[] | undefined = v.matches?.map((match: any) => v.memories.find((m: any) => m.id === match.id && m.layer === match.layer)).filter(Boolean);
  const shown: any[] = matched ?? v.memories;
  const call = (path: string, body: Record<string, unknown>) =>
    post(path, { ...body, ...(cwd ? { cwd } : {}) }).then(
      (answer) => {
        setProblem(undefined);
        view.reload();
        return answer;
      },
      (error) => {
        setProblem(messageOf(error));
        throw error;
      },
    );
  const groups = (["project", "user"] as const).map((layer) => ({ layer, memories: shown.filter((m) => m.layer === layer) })).filter((g) => g.memories.length > 0);
  return (
    <section id="settings-memory" aria-label="Memory">
      <p class="facts">
        Each memory is a markdown file; the index is rebuilt from the files after each change. A deleted memory is moved to <code>.deleted/</code> in its folder, never removed.
      </p>
      <p>
        Yours: <code>{v.folders.user}</code>
        {v.folders.project && (
          <>
            {" "}
            · the project's: <code>{v.folders.project}</code>
          </>
        )}
      </p>
      <form
        class="memory-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setSearched(typed.trim());
        }}
      >
        <label for="memory-search">Search memory</label>{" "}
        <input id="memory-search" type="search" value={typed} onInput={(event) => setTyped(event.currentTarget.value)} />{" "}
        <button type="submit">Search</button>
        {searched && (
          <>
            {" "}
            <button
              type="button"
              onClick={() => {
                setTyped("");
                setSearched("");
              }}
            >
              Show all
            </button>
          </>
        )}
      </form>
      {problem && <ErrorLine message={problem} />}
      {v.problems.map((p: any) => (
        <p class="notice">{`The memory file ${p.path} ${p.problem}; it is left out.`}</p>
      ))}
      {matched && <p role="status">{matched.length === 0 ? `No memory matches “${searched}”.` : `${matched.length} best ${matched.length === 1 ? "match" : "matches"} for “${searched}”, best first.`}</p>}
      {!matched && v.memories.length === 0 && <p role="status">No memories yet.</p>}
      {groups.map((group) => (
        <>
          <h3>{group.layer === "project" ? "The project's" : "Yours"}</h3>
          <ul class="memory-list">
            {(matched ? group.memories : [...group.memories].sort((a, b) => a.type.localeCompare(b.type) || a.id.localeCompare(b.id))).map((m: any) => (
              <MemoryRow memory={m} open={open === keyOf(m)} onOpen={() => setOpen(open === keyOf(m) ? undefined : keyOf(m))} call={call} />
            ))}
          </ul>
        </>
      ))}
    </section>
  );
}

/** Why a memory may be stale, in words. */
function staleText(reason: any): string {
  if (reason.kind === "age") return `last verified ${reason.since}, ${reason.days} days ago`;
  return reason.now === null ? `${reason.file} is gone` : `${reason.file} changed since it was verified`;
}

/** A conflict on a memory, in words. */
function conflictText(conflict: any): string {
  const what = conflict.from ? `${conflict.from} disagrees with it` : conflict.with ? `disagrees with ${conflict.with}` : "contradicted by a session";
  return `${what}: ${conflict.why}`;
}

/** The provenance columns of a memory: where it came from, approved, verified, used, and its flags. */
function MemoryProvenance({ memory: m }: { memory: any }) {
  const flags = m.flags ?? { unapproved: !m.approved, stale: [], conflicts: [] };
  const sessions = [...new Set<string>((m.uses ?? []).map((use: any) => use.sessionId))];
  return (
    <dl class="memory-provenance">
      <div data-col="source">
        <dt>From</dt>
        <dd>{m.source.length === 0 ? <span class="muted">by hand</span> : m.source.map((id: string, i: number) => <>{i > 0 && ", "}<SessionLink id={id} /></>)}</dd>
      </div>
      <div data-col="approved">
        <dt>Approved</dt>
        <dd>{m.approved ?? <span class="memory-flag unapproved">unapproved</span>}</dd>
      </div>
      <div data-col="verified">
        <dt>Verified</dt>
        <dd>{m.verified ?? <span class="muted">never</span>}</dd>
      </div>
      <div data-col="used">
        <dt>Reached</dt>
        <dd>{sessions.length === 0 ? <span class="muted">no session</span> : `${sessions.length} session${sessions.length === 1 ? "" : "s"}`}</dd>
      </div>
      <div data-col="flags">
        <dt>Flags</dt>
        <dd>
          {m.retired && <span class="memory-flag retired">retired</span>}
          {flags.stale.length > 0 && (
            <span class="memory-flag stale" title={flags.stale.map(staleText).join("; ")}>
              may be stale
            </span>
          )}
          {flags.conflicts.length > 0 && (
            <span class="memory-flag conflict" title={flags.conflicts.map(conflictText).join("; ")}>
              in conflict
            </span>
          )}
          {!m.retired && flags.stale.length === 0 && flags.conflicts.length === 0 && <span class="muted">none</span>}
        </dd>
      </div>
    </dl>
  );
}

function MemoryRow({ memory: m, open, onOpen, call }: { memory: any; open: boolean; onOpen: () => void; call: (path: string, body: Record<string, unknown>) => Promise<any> }) {
  const [editing, setEditing] = useState<"edit" | "supersede">();
  const gone = m.supersededBy ? `superseded by ${m.supersededBy}` : undefined;
  const flags = m.flags ?? { unapproved: !m.approved, stale: [], conflicts: [] };
  const uses: any[] = m.uses ?? [];
  const target = { layer: m.layer, id: m.id };
  return (
    <li class={`memory-item${m.layer === "project" ? " from-project" : ""}${gone || m.retired ? " off" : ""}`} data-memory={m.id}>
      <div class="memory-head">
        <button type="button" class="memory-open" aria-expanded={open ? "true" : "false"} onClick={onOpen}>
          {m.description}
        </button>{" "}
        <span class="source">{m.type}</span> <Source layer={m.layer} />
        {m.pinned && <span class="source pinned">pinned</span>}
        {gone && <span class="muted"> ({gone})</span>}
        {m.expires && <span class="muted"> (until {m.expires})</span>}
      </div>
      <MemoryProvenance memory={m} />
      {m.withheld && <p class="facts">{m.withheld.length ? "Automatic use withheld: " + m.withheld.join("; ") : "Eligible for automatic use"}</p>}
      {open && (
        <div class="memory-body">
          <p class="facts">
            <code>{m.id}</code>
            {m.tags.length > 0 && ` · tags: ${m.tags.join(", ")}`}
            {m.created && ` · created ${m.created}`}
          </p>
          <FilePath path={m.path} />
          {flags.stale.length > 0 && (
            <p class="memory-why stale" role="note">
              May be stale: {flags.stale.map(staleText).join("; ")}. Verify it if it still holds; edit, supersede or retire it if not.
            </p>
          )}
          {flags.conflicts.map((conflict: any) => (
            <p class="memory-why conflict" role="note">
              In conflict: {conflictText(conflict)}
              {conflict.session && (
                <>
                  {" "}
                  (found in <SessionLink id={conflict.session} />)
                </>
              )}
              . Verify it if it holds; edit, supersede or retire it if not.
            </p>
          ))}
          {m.files.length > 0 && (
            <p class="facts memory-files">
              About: {m.files.map((file: any, i: number) => <>{i > 0 && ", "}<code>{file.path}</code></>)}
            </p>
          )}
          {uses.length > 0 && (
            <p class="facts memory-uses">
              Reached:{" "}
              {uses.map((use: any, i: number) => (
                <>
                  {i > 0 && ", "}
                  <SessionLink id={use.sessionId} /> ({use.how === "get" ? "read" : "recalled"} {String(use.time).slice(0, 10)})
                </>
              ))}
            </p>
          )}
          {editing ? (
            <MemoryForm memory={m} mode={editing} onCancel={() => setEditing(undefined)} onSave={(changes) => call(`/api/memory/${editing}`, { ...target, changes }).then(() => setEditing(undefined))} />
          ) : (
            <>
              <pre class="memory-text">{m.body}</pre>
              <p class="memory-actions">
                <button type="button" onClick={() => setEditing("edit")}>
                  Edit
                </button>{" "}
                <button type="button" onClick={() => call("/api/memory/edit", { ...target, changes: { pinned: !m.pinned } })}>
                  {m.pinned ? "Unpin" : "Pin"}
                </button>{" "}
                {!m.approved && (
                  <>
                    <button type="button" onClick={() => call("/api/memory/approve", target)}>
                      Approve
                    </button>{" "}
                  </>
                )}
                {!gone && !m.retired && (
                  <>
                    <button type="button" onClick={() => call("/api/memory/verify", { ...target, hash: m.hash }).catch(() => {})}>
                      Verify
                    </button>{" "}
                  </>
                )}
                {!gone && (
                  <>
                    <button type="button" onClick={() => call("/api/memory/retire", { ...target, retired: !m.retired })}>
                      {m.retired ? "Bring back" : "Retire"}
                    </button>{" "}
                  </>
                )}
                {!gone && (
                  <>
                    <button type="button" onClick={() => setEditing("supersede")}>
                      Supersede
                    </button>{" "}
                  </>
                )}
                <button type="button" class="danger" onClick={() => call("/api/memory/delete", target)}>
                  Delete
                </button>
              </p>
            </>
          )}
        </div>
      )}
    </li>
  );
}

function MemoryForm({ memory: m, mode, onCancel, onSave }: { memory: any; mode: "edit" | "supersede"; onCancel: () => void; onSave: (changes: Record<string, unknown>) => Promise<unknown> }) {
  const [description, setDescription] = useState(m.description);
  const [type, setType] = useState(m.type);
  const [expires, setExpires] = useState(m.expires ?? "");
  const [tags, setTags] = useState(m.tags.join(", "));
  const [body, setBody] = useState(m.body);
  const [files, setFiles] = useState(m.files.map((file: any) => file.path).join(", "));
  return (
    <form
      class="memory-form"
      aria-label={mode === "edit" ? `Edit ${m.id}` : `Supersede ${m.id}`}
      onSubmit={(event) => {
        event.preventDefault();
        // An expiry-only change is not an endorsement of the text. In particular
        // it must not clear a conflict or refresh a stale reference hash.
        const changes: Record<string, unknown> = {};
        if (description !== m.description) changes.description = description;
        if (type !== m.type) changes.type = type;
        if (expires !== (m.expires ?? "")) changes.expires = expires || null;
        if (body !== m.body) changes.body = body;
        if (tags !== m.tags.join(", ")) changes.tags = tags.split(",").map((t: string) => t.trim()).filter(Boolean);
        if (files !== m.files.map((file: any) => file.path).join(", ")) changes.files = files.split(",").map((f: string) => f.trim()).filter(Boolean);
        void onSave(changes).catch(() => {});
      }}
    >
      {mode === "supersede" && <p class="facts">A new memory replaces this one; this file stays, marked superseded, and leaves search and recall.</p>}
      <p class="field">
        <label for={`desc-${m.id}`}>Description</label>
        <input id={`desc-${m.id}`} size={60} value={description} onInput={(event) => setDescription(event.currentTarget.value)} />
      </p>
      <p class="field">
        <label for={`type-${m.id}`}>Type</label>
        <select id={`type-${m.id}`} value={type} onChange={(event) => setType(event.currentTarget.value)}>
          {TYPES.map((t) => (
            <option value={t}>{t}</option>
          ))}
        </select>
      </p>
      <p class="field">
        <label for={`tags-${m.id}`}>Tags</label>
        <input id={`tags-${m.id}`} size={40} value={tags} onInput={(event) => setTags(event.currentTarget.value)} />
      </p>
      <p class="field">
        <label for={`expires-${m.id}`}>Use through (optional)</label>
        <input id={`expires-${m.id}`} type="date" value={expires} onInput={event => setExpires(event.currentTarget.value)} />
      </p>
      <p class="field">
        <label for={`files-${m.id}`}>Files it is about</label>
        <input id={`files-${m.id}`} size={60} value={files} onInput={(event) => setFiles(event.currentTarget.value)} />
      </p>
      <p class="field">
        <label for={`body-${m.id}`}>Text</label>
        <textarea id={`body-${m.id}`} rows={6} cols={70} value={body} onInput={(event) => setBody(event.currentTarget.value)} />
      </p>
      <p>
        <button type="submit">{mode === "edit" ? "Save" : "Save as new memory"}</button>{" "}
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </p>
    </form>
  );
}
