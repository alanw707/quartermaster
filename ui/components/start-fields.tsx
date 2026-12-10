/**
 * The provider, model, project folder and permission level fields, shared by
 * the new-session form and the Handoff panel. The folder is typed, chosen in
 * the system folder dialog (in the desktop app), or picked from the folders
 * sessions were last started in.
 */
import { canPickFolder, pickFolder } from "../state/folder-picker.ts";
import type { StartForm } from "../state/start-settings.ts";
import { Field } from "./common.tsx";

export function StartFields({ form }: { form: StartForm }) {
  return (
    <>
      <Field label="Provider">
        <select
          name="provider"
          value={form.provider.value}
          onChange={(event) => {
            form.touched.model = true;
            void form.chooseProvider(event.currentTarget.value);
          }}
        >
          <option value="">choose a provider</option>
          {form.providers.map((name) => (
            <option value={name}>{name}</option>
          ))}
        </select>
      </Field>
      <Field label="Model">
        <select
          name="model"
          required
          value={form.model.value}
          onChange={(event) => {
            form.touched.model = true;
            form.model.value = event.currentTarget.value;
          }}
        >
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
      <FolderChoices form={form} />
      <Field label="Permissions">
        <select
          name="permissionLevel"
          value={form.permissionLevel.value}
          onChange={(event) => {
            form.touched.permissionLevel = true;
            form.permissionLevel.value = event.currentTarget.value;
          }}
        >
          <option value="ask">ask: before every write, edit and command</option>
          <option value="allow-edits">allow-edits: writes and edits go ahead, commands still ask</option>
          <option value="yolo">yolo: every write, edit and command runs without asking</option>
        </select>
      </Field>
    </>
  );
}

/** The system folder dialog's button (in the desktop app only) and the recent folders, each filling the folder field. */
function FolderChoices({ form }: { form: StartForm }) {
  const recent = form.recentFolders.value;
  const dialog = canPickFolder();
  if (!dialog && recent.length === 0) return null;
  return (
    <div class="folder-choices">
      {dialog && (
        <p>
          <button
            type="button"
            onClick={async () => {
              const folder = await pickFolder("Project folder", form.cwd.value.trim() || undefined);
              if (folder) await form.chooseFolder(folder);
            }}
          >
            Choose folder…
          </button>
        </p>
      )}
      {recent.length > 0 && (
        <div class="recent-folders" role="group" aria-label="Recent folders">
          <span class="muted">Recent:</span>
          <ul>
            {recent.map((folder) => (
              <li>
                <button type="button" class={folder === form.cwd.value ? "current" : undefined} title={folder} onClick={() => void form.chooseFolder(folder)}>
                  {folder}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
