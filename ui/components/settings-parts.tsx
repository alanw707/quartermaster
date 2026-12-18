/**
 * What the Settings screens share (views/settings.tsx and views/settings-extensible.tsx): where a
 * value came from, a section's data read afresh, a file's path with its actions, and an error line.
 */
import { useEffect, useState } from "preact/hooks";
import { api, post } from "../api.ts";
import { messageOf } from "../format.ts";
import { settingsFolder } from "../state/settings.ts";

/** Where a value, prompt or rule came from. The project's is marked. */
export function Source({ layer }: { layer: string }) {
  return (
    <span class={`source ${layer}`} title={layer === "project" ? "from the project's .quartermaster folder" : undefined}>
      {layer}
    </span>
  );
}

/** A section's data, read each time it is shown or `reload` is called; `error` when the core refused. */
export function useFresh<T>(path: string | undefined, { keepOnReload = false } = {}): { data?: T; error?: string; reload: () => void; set: (data: T) => void } {
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (path === undefined) return;
    let current = true;
    if (!keepOnReload) setState({});
    api(path).then(
      (data) => current && setState({ data }),
      (error) => current && setState({ error: messageOf(error) }),
    );
    return () => {
      current = false;
    };
  }, [path, round, keepOnReload]);
  return { ...state, reload: () => setRound((n) => n + 1), set: (data) => setState({ data }) };
}

/** A file's path with what can be done with it: open it in the system's app for it, copy the path. */
export function FilePath({ path, exists = true, compact = false }: { path: string; exists?: boolean; compact?: boolean }) {
  const [said, setSaid] = useState<string>();
  const cwd = settingsFolder.value;
  return (
    <span class={`file-path${compact ? " file-path-compact" : ""}`}>
      <code title={compact ? path : undefined}>{path}</code>
      {!exists && <span class="muted"> (not there yet)</span>}{" "}
      {exists && (
        <button
          type="button"
          class="small"
          aria-label={`Open ${path}`}
          onClick={() => post("/api/files/open", { path, ...(cwd ? { cwd } : {}) }).then(() => setSaid("opened"), (e) => setSaid(messageOf(e)))}
        >
          Open
        </button>
      )}{" "}
      <button
        type="button"
        class="small"
        aria-label={`Copy path for ${path}`}
        onClick={() => navigator.clipboard.writeText(path).then(() => setSaid("path copied"), (e) => setSaid(messageOf(e)))}
      >
        Copy path
      </button>
      {said && <span class="muted" role="status"> {said}</span>}
    </span>
  );
}

export function ErrorLine({ message }: { message: string }) {
  return (
    <p class="error" role="alert">
      {message}
    </p>
  );
}
