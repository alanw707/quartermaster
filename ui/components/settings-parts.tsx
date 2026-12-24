/**
 * What the Settings screens share (views/settings.tsx and views/settings-extensible.tsx): where a
 * value came from, a section's data read afresh, a file's path with its actions, and an error line.
 */
import { batch } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import { api, post } from "../api.ts";
import { layerName, messageOf } from "../format.ts";
import { forget, resource, type Resource } from "../state/resource.ts";
import { settingsFolder } from "../state/settings.ts";

/** Where a value, prompt or rule came from. The project's is marked. */
export function Source({ layer }: { layer: string }) {
  return (
    <span class={`source ${layer}`} title={layer === "project" ? "from the project's .quartermaster folder" : undefined}>
      {layerName(layer)}
    </span>
  );
}

let freshes = 0;

/**
 * A section's data, read each time it is shown or `reload` is called (state/resource.ts); `error` when the core refused.
 * What was read before is cleared as the next read starts, unless `keepOnReload`: then it stays shown until replaced.
 */
export function useFresh<T>(path: string | undefined, { keepOnReload = false } = {}): { data?: T; error?: string; reload: () => void; set: (data: T) => void } {
  const [key] = useState(() => `fresh:${++freshes}`);
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<Resource<T>>();
  useEffect(() => {
    if (path === undefined) return;
    const next = resource<T>(key, `${round} ${path}`, () => api(path));
    if (!keepOnReload) batch(() => {
      next.data.value = undefined;
      next.error.value = undefined;
    });
    setRead(next);
  }, [path, round, keepOnReload]);
  useEffect(() => () => forget(key), [key]);
  const error = read?.error.value;
  const data = read?.data.value;
  return {
    ...(data !== undefined ? { data } : {}),
    ...(error !== undefined ? { error: messageOf(error) } : {}),
    reload: () => setRound((n) => n + 1),
    set: (data) => read?.set(data),
  };
}

/** A file's path with what can be done with it: open it in the system's app for it, copy the path. */
export function FilePath({ path, exists = true, compact = false }: { path: string; exists?: boolean; compact?: boolean }) {
  const [said, setSaid] = useState<string>();
  const cwd = settingsFolder.value;
  return (
    <span class={`file-path${compact ? " file-path-compact" : ""}`}>
      {/* A long path breaks after a folder, not inside its name. */}
      <code title={compact ? path : undefined}>{path.split(/(?<=[\\/])/).map((part) => <>{part}<wbr /></>)}</code>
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
