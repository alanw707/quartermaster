import { useState } from "preact/hooks";
import { useFresh } from "../components/settings-parts.tsx";

export type SettingRow = {
  key: string;
  value: unknown;
  source: "default" | "user" | "project";
  layers: { default: unknown; user?: unknown; project?: unknown };
  input: { kind: "choice"; choices: unknown[] } | { kind: "text" } | { kind: "json" };
};

export const shown = (value: unknown) => (value === null ? "none" : typeof value === "string" ? value : JSON.stringify(value));

export function optionName(key: string, value: unknown) {
  if (key === "desktop.autoCollapseOutput" || key === "sandbox") return value ? "On" : "Off";
  if (key === "projectFolder" && value === null) return "Quartermaster in your Documents";
  if (key === "desktop.graphics") return value === "smooth" ? "Smooth streaming" : "System default";
  return shown(value);
}

export function draftOf(row: SettingRow) {
  if (row.input.kind === "text") return row.value === null ? "" : String(row.value);
  return JSON.stringify(row.value);
}

export function DefaultModel({ provider, value, saving, save }: {
  provider: unknown; value: unknown; saving: boolean; save: (id: string | null) => void;
}) {
  const path = typeof provider === "string" ? `/api/providers/${encodeURIComponent(provider)}/models` : undefined;
  // Visiting Settings alone must not contact a model provider.
  const [requested, request] = useState(false);
  const { data, error, reload } = useFresh<{ models: { id: string; name: string }[] }>(requested ? path : undefined);
  const models = data?.models ?? [];
  const id = typeof value === "string" ? value : "";
  const hint = !path ? "Choose a default provider first" : !requested ? "Choose a model" : error ? "Models unavailable"
    : !data ? "Loading models…" : !models.length ? "No models available" : "None";
  return <>
    <select class="change-value" aria-label="Default model" value={id} disabled={saving || !path}
      onFocus={() => request(true)} onPointerEnter={() => request(true)}
      onChange={event => { if (models.length) save(event.currentTarget.value || null); }}>
      <option value="">{hint}</option>
      {id && !models.some(model => model.id === id) && <option value={id} disabled>{id}{data && " (not listed)"}</option>}
      {models.map(model => <option key={model.id} value={model.id}>{model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id}</option>)}
    </select>
    {error && <><span role="alert" class="error">{error}</span><button type="button" onClick={reload}>Retry</button></>}
  </>;
}
