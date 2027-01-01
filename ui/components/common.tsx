/** Small pieces every view uses. Text is always rendered as text, never as HTML. */
import { cloneElement, createContext, type ComponentChildren, type JSX } from "preact";
import { useContext, useEffect, useRef, useState } from "preact/hooks";
import { forget, resource, type Resource } from "../state/resource.ts";
import type { Problem } from "../state/start-settings.ts";
import { entryOf, plainName, sessionName } from "../state/session-list.ts";
import { fail, openSessionView } from "../state/route.ts";
import { ProblemText } from "./login-link.tsx";
import { layerName } from "../format.ts";

/** A link that runs `action` instead of navigating. */
export function Link({ action, children }: { action: () => void; children: ComponentChildren }) {
  return (
    <a
      href="#"
      onClick={(event) => {
        event.preventDefault();
        action();
      }}
    >
      {children}
    </a>
  );
}

/** A link to a session: its live view when this core is running it, else the past-session view. */
export function SessionLink({ id, status, plain = false }: { id: string; status?: string; plain?: boolean }) {
  const name = plain ? plainName(id) : sessionName(id);
  return <a href="#" class="session-link" data-session-link={id} title={name} onClick={event => {
    event.preventDefault();
    openSessionView(id, status);
  }}>{name}</a>;
}

/** How many sessions a list names before folding the rest away. */
const NAMED = 5;

/** The sessions something is about: one is a link in its line, several are a list, since names have commas of their own. */
export function SessionLinks({ ids, note }: { ids: readonly string[]; note?: (index: number) => ComponentChildren }) {
  const link = (id: string, i: number) => <><SessionLink id={id} />{note && <> {note(i)}</>}</>;
  if (ids.length === 1) return link(ids[0]!, 0);
  const items = ids.map((id, i) => <li>{link(id, i)}</li>);
  return (
    <div class="session-links">
      <ul>{items.slice(0, NAMED)}</ul>
      {items.length > NAMED && <details><summary>{items.length - NAMED} more</summary><ul>{items.slice(NAMED)}</ul></details>}
    </div>
  );
}

/** The one way a view says it is still loading. */
export function Loading({ what }: { what?: string }) {
  return <p role="status" class="muted">Loading{what && " " + what}…</p>;
}

/** A table with a header row. `onRow` opens a row from anywhere on it; its link stays the way in from the keyboard. `numeric` columns are right-aligned. */
export function Table({
  headings,
  rows,
  id,
  numeric = [],
  caption,
  onRow,
}: {
  headings: string[];
  rows: ComponentChildren[][];
  id?: string;
  numeric?: number[];
  caption?: string;
  onRow?: (index: number) => void;
}) {
  const num = (i: number) => (numeric.includes(i) ? "num" : undefined);
  return (
    <table id={id}>
      {caption !== undefined && <caption>{caption}</caption>}
      <thead>
        <tr>
          {headings.map((h, i) => (
            <th class={num(i)}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, at) => (
          <tr onClick={onRow && (event => {
            // A link or button does its own work, and selecting text is not a click on the row.
            if ((event.target as Element).closest("a, button") || getSelection()?.toString()) return;
            onRow(at);
          })}>
            {row.map((c, i) => (
              <td class={num(i)}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A labelled form field: `children` is the control; its id comes from the label. */
export function Field({ label, children }: { label: string; children: JSX.Element }) {
  const id = `field-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <p class="field">
      <label for={id}>{label}</label>
      {cloneElement(children, { id })}
    </p>
  );
}

/** A paragraph for problems, hidden while there is none. A missing login links to the Providers screen. */
export function ProblemLine({ problem }: { problem: Problem }) {
  return (
    <p class="error" role="alert" hidden={!problem.value}>
      {problem.value ? <ProblemText message={problem.value} /> : ""}
    </p>
  );
}

/** What a session's `session_start` says for its header (`start` of `GET /api/sessions/:id`). */
export type StartFactsBody = { lead?: true; fromChat?: string; chatOnly?: true; permissionLevel: string | null; projectFiles: string[]; extensions?: { name: string; layer: string }[]; worktree?: SessionWorktree; shellUntracked?: true };

/** The worktree a session was started in (milestone eight, ticket 07), as its `session_start` records it. */
export type SessionWorktree = { path: string; branch: string; repo: string; startHead: string };

/**
 * The header lines from a session's start: the permission level, said
 * the project files that applied
 * (story 13), and the extensions loaded (milestone five). Nothing for a body without `start`.
 */
export function StartFacts({ start }: { start?: StartFactsBody }) {
  if (!start) return null;
  const level = start.permissionLevel;
  const fromChat = start.fromChat;
  return (
    <>
      {fromChat && <p class="start-facts">Source chat: <a href="#" data-session-link={fromChat} onClick={event => {
        event.preventDefault();
        openSessionView(fromChat, entryOf(fromChat)?.status);
      }}>Open source chat</a></p>}
      {start.worktree && (
        <p class="start-facts" id="worktree">
          {`Worktree ${start.worktree.path} on branch ${start.worktree.branch}, of ${start.worktree.repo} from ${start.worktree.startHead.slice(0, 7)}`}
        </p>
      )}
      {/* Outside git, shell commands are not scanned for the files they change (milestone eight, ticket 02). */}
      {start.shellUntracked && (
        <p class="start-facts" id="shell-untracked">
          Shell changes are not tracked here (not a git repository).
        </p>
      )}
      {level === "yolo" ? (
        <p class="start-facts" id="permission-level">
          Permission level yolo: every write, edit and command runs without asking.
        </p>
      ) : (
        level && (
          <p class="start-facts" id="permission-level">
            Permission level {level}
          </p>
        )
      )}
      {start.projectFiles.length > 0 && (
        <p class="start-facts" id="project-files">
          <span class="source project" title="from the project's .quartermaster folder">
            project
          </span>{" "}
          files applied: {start.projectFiles.join(", ")}
        </p>
      )}
      {start.extensions && start.extensions.length > 0 && (
        <p class="start-facts" id="extensions">
          Extensions: {start.extensions.map((e) => `${e.name} (${layerName(e.layer)})`).join(", ")}
        </p>
      )}
    </>
  );
}

/** A notice paragraph per note, as `note: ...`. */
export function Notes({ notes }: { notes: string[] }) {
  return (
    <>
      {notes.map((note) => (
        <p class="notice">note: {note}</p>
      ))}
    </>
  );
}

/**
 * Where a load's failure goes, for views shown outside the middle pane (the
 * drawer): left unset, a failure replaces the middle pane's view.
 */
export const LoadFailure = createContext<((error: unknown) => void) | undefined>(undefined);

/**
 * Which version of a session's figures the views under it show (the drawer's
 * panels: state/session-list.ts `changesOf`). A view's loads are read again when
 * it changes, the figures read before staying shown until the new ones arrive.
 */
export const LoadVersion = createContext(0);

let loads = 0;

/**
 * A view's data, loaded as it mounts (and again for each `LoadVersion`): undefined
 * until it first arrives, so the view shows complete or not at all. A failure
 * replaces the view with the page's error, as it always has (or goes where `LoadFailure` says).
 */
export function useLoad<T>(load: () => Promise<T>): T | undefined {
  const failed = useContext(LoadFailure) ?? fail;
  const version = useContext(LoadVersion);
  const [key] = useState(() => `load:${++loads}`);
  const latest = useRef(load);
  latest.current = load;
  const [read, setRead] = useState<Resource<T>>();
  useEffect(() => setRead(resource(key, version, () => latest.current())), [key, version]);
  useEffect(() => () => forget(key), [key]);
  const error = read?.error.value;
  useEffect(() => {
    if (error !== undefined) failed(error);
  }, [error]);
  return read?.data.value;
}
