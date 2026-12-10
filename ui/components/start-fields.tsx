/**
 * The provider, model, project folder and permission level fields, shared by
 * the new-session form and the Handoff panel.
 */
import type { StartForm } from "../state/start-settings.ts";
import { Field } from "./common.tsx";

export function StartFields({ form }: { form: StartForm }) {
  return (
    <>
      <Field label="Provider">
        <select name="provider" value={form.provider.value} onChange={(event) => void form.chooseProvider(event.currentTarget.value)}>
          <option value="">choose a provider</option>
          {form.providers.map((name) => (
            <option value={name}>{name}</option>
          ))}
        </select>
      </Field>
      <Field label="Model">
        <select name="model" required value={form.model.value} onChange={(event) => (form.model.value = event.currentTarget.value)}>
          {form.models.value.map((m) => (
            <option value={m.id}>{m.label}</option>
          ))}
        </select>
      </Field>
      <Field label="Project folder">
        <input
          name="cwd"
          type="text"
          required
          placeholder="C:\path\to\project"
          size={60}
          value={form.cwd.value}
          onInput={(event) => (form.cwd.value = event.currentTarget.value)}
        />
      </Field>
      <Field label="Permissions">
        <select name="permissionLevel" value={form.permissionLevel.value} onChange={(event) => (form.permissionLevel.value = event.currentTarget.value)}>
          <option value="ask">ask: before every write, edit and command</option>
          <option value="allow-edits">allow-edits: writes and edits go ahead, commands still ask</option>
        </select>
      </Field>
    </>
  );
}
