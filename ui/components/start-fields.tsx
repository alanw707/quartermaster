/**
 * The provider, model, project folder and permission level, shared by
 * the new-session form and the Handoff panel. The folder is typed, chosen in
 * the system folder dialog (in the desktop app), or picked from the folders
 * sessions were last started in. The thinking level and context window are
 * the picked model's to offer (ADR-0018): a row of choices each, or a line
 * saying what the model has when there is nothing to choose.
 */
import { canPickFolder, pickFolder } from "../state/folder-picker.ts";
import { levelName, shortTokens } from "../state/model-menu.ts";
import { THINKING_ORDER, type StartForm } from "../state/start-settings.ts";
import { providerTitle } from "../state/providers.ts";
import { BOT_NAMES, isBot } from "../../src/bot-names.ts";
import { Field } from "./common.tsx";

export function StartFields({ form, workIn = false, lead = false }: { form: StartForm; workIn?: boolean; lead?: boolean }) {
  // A new session asks where first: the model starts as the settings say, and seldom changes.
  const who = <>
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
            <option value={name}>{providerTitle(name)}</option>
          ))}
        </select>
      </Field>
      <Field label="Model">
        {/* Until a provider is chosen there is nothing to list: disabled, saying so, not an empty box. */}
        <select
          name="model"
          required
          disabled={!form.provider.value}
          value={form.model.value}
          onChange={(event) => {
            form.touched.model = true;
            form.model.value = event.currentTarget.value;
          }}
        >
          {!form.provider.value && <option value="">choose a provider first</option>}
          {form.models.value.map((m) => (
            <option value={m.id}>{m.label}</option>
          ))}
        </select>
      </Field>
      <ThinkingChoice form={form} brief={workIn} />
      <ContextChoice form={form} brief={workIn} />
  </>;
  const where = <>
      {workIn && !lead && <Field label="Session mode">
        <select name="bot" value={form.bot.value ?? ""} onChange={event => {
          const name = event.currentTarget.value;
          form.bot.value = isBot(name) ? name : undefined;
        }}>
          <option value="">Normal</option>
          {form.customBots.value.map(bot => <option key={bot.id} value={bot.id}>Bot · {bot.label}</option>)}
          {Object.entries(BOT_NAMES).map(([id, name]) => <option key={id} value={id}>Bot · {name}</option>)}
        </select>
      </Field>}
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
      {workIn && <WorkPlace form={form} />}
      {workIn && <WorkInChoice form={form} />}

  </>;
  return (
    <>
      {workIn ? <>{where}<div class="start-choices">{who}</div></> : <>{who}{where}</>}
      {/* The level is the settings', not a choice here (ADR-0032); what it means is said before anything starts. */}
      <p class="field" id="start-permissions"><span class="muted">{lead ? "A new chat stays in this folder. Outside reads and setup commands require approval. Writing jobs need a Git commit." : form.bot.value ? "Bots read and suggest. Changes go through specialist workers for your review." : LEVEL_LINE[form.permissionLevel.value]}{form.sandbox.value && " Commands can change files only in the project."}</span></p>
    </>
  );
}

const LEVEL_LINE: Record<string, string> = {
  yolo: "Edits and commands run without asking.",
  "allow-edits": "Edits go ahead; commands ask first, as your settings say.",
  ask: "Edits and commands ask first, as your settings say.",
};

/** What each thinking level means for the wait and the bill, shown under the row for the one picked. */
const THINKING_HINT: Record<string, string> = {
  off: "Answers straight away, without thinking first.",
  minimal: "The briefest think before answering.",
  low: "A short think: quick, for simple work.",
  medium: "A balanced think, for everyday work.",
  high: "A longer think for hard problems: slower, and costs more.",
  xhigh: "The longest think the model allows: slowest, and costs the most.",
};

/** A level's name on its button: "Extra high" for xhigh. */


/** A row of choices, one picked: radio buttons drawn as a segmented control, so the arrow keys move along it. */
function ChoiceRow({ label, name, options, value, hint, onPick }: { label: string; name: string; options: { value: string; label: string }[]; value: string | undefined; hint?: string; onPick: (value: string) => void }) {
  const id = `choice-${name}`;
  return (
    <div class="field choice" role="radiogroup" aria-labelledby={id}>
      <span class="field-name" id={id}>
        {label}
      </span>
      <span class="pills">
        {options.map((option) => (
          <label class="pill">
            <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onPick(option.value)} />
            <span>{option.label}</span>
          </label>
        ))}
      </span>
      {hint && <span class="hint">{hint}</span>}
    </div>
  );
}

/** A field with nothing to choose: what the model has, said plainly. */
function FixedLine({ label, children }: { label: string; children: string }) {
  return (
    <p class="field fixed">
      <span class="field-name">{label}</span>
      <span class="muted">{children}</span>
    </p>
  );
}

/** The thinking level the session starts with: the model's levels, the settings' one picked, as near as the model allows. */
function ThinkingChoice({ form, brief }: { form: StartForm; brief: boolean }) {
  if (!form.option.value) return null;
  const levels = [...form.thinkingLevels.value].sort((a, b) => THINKING_ORDER.indexOf(a) - THINKING_ORDER.indexOf(b));
  if (levels.length < 2) return <FixedLine label="Thinking">This model answers without thinking first.</FixedLine>;
  const picked = form.thinking.value;
  const wanted = form.wantedThinking.value;
  // Said when the level asked for is more than this model takes, so the row's choice is no surprise.
  const clamped = picked !== undefined && picked !== wanted ? ` (${levelName(wanted)} is not one of this model's levels.)` : "";
  return (
    <ChoiceRow
      label="Thinking"
      name="thinking"
      options={levels.map((level) => ({ value: level, label: levelName(level) }))}
      value={picked}
      hint={picked && (!brief || clamped) ? THINKING_HINT[picked] + clamped : undefined}
      onPick={(level) => {
        form.touched.thinking = true;
        form.wantedThinking.value = level;
      }}
    />
  );
}

/** The context window the session starts with, when the model offers more than one. `brief`: the model's own line says the only one. */
function ContextChoice({ form, brief }: { form: StartForm; brief: boolean }) {
  const windows = form.contextWindows.value;
  const picked = form.contextWindow.value;
  if (windows.length < 2) return picked === undefined || brief ? null : <FixedLine label="Context window">{`${shortTokens(picked)} tokens`}</FixedLine>;
  return (
    <ChoiceRow
      label="Context window"
      name="contextWindow"
      options={windows.map((tokens) => ({ value: String(tokens), label: shortTokens(tokens) }))}
      value={picked === undefined ? undefined : String(picked)}
      hint="How much of the session the model holds before it needs a Handoff."
      onPick={(tokens) => (form.wantedWindow.value = Number(tokens))}
    />
  );
}

/**
 * Work in: this folder / a new worktree (milestone eight, ticket 07), for a git folder only.
 * The default is the core's: a new worktree when another running session in the checkout has
 * already changed files. Under the row, why the default is what it is.
 */
function WorkInChoice({ form }: { form: StartForm }) {
  const offer = form.workInOffer.value;
  if (!offer?.git) return null;
  const branch = offer.git.branch ? `on ${offer.git.branch}` : "with a detached HEAD";
  const where = form.workIn.value === "worktree" ? `A new branch from HEAD, in a folder of its own under Quartermaster's worktrees.` : `The checkout itself, ${branch}.`;
  return (
    <ChoiceRow
      label="Work in"
      name="workIn"
      options={[
        { value: "folder", label: "this folder" },
        { value: "worktree", label: "a new worktree" },
      ]}
      value={form.workIn.value}
      hint={`${where} ${offer.reason.replace(/^Session [\w-]+ is running here/, "Another session is running here")}`}
      onPick={(value) => {
        form.touched.workIn = true;
        form.workIn.value = value as "folder" | "worktree";
      }}
    />
  );
}

/**
 * Where the session will run, for the folder in the field now, however it got there (typed, Recent or the
 * dialog): said while its check is under way, when it is not there, and once it is known.
 */
function WorkPlace({ form }: { form: StartForm }) {
  const place = form.place.value;
  let line = "";
  if (place?.state === "checking") line = `Checking ${place.folder}…`;
  else if (place?.state === "unchecked") line = `Could not check ${place.folder} (${place.problem}). Start checks it again.`;
  else if (place?.state === "ready") {
    const git = place.offer?.git;
    line = place.offer?.creates ? `This folder does not exist yet. Quartermaster will create it when you start. No project selection needed.`
      : !git ? `Runs in ${place.folder}.`
      : form.workIn.value === "worktree" ? `Runs in a new worktree of ${git.root}.`
      : `Runs in ${place.folder} ${git.branch ? `on ${git.branch}` : "with a detached HEAD"}.`;
  }
  return (
    <p id="work-place" class="field work-place" role="status" aria-live="polite">
      {place?.state === "missing" ? <span class="error">{place.problem}</span> : line && <span class="muted">{line}</span>}
    </p>
  );
}

/** The system folder dialog's button (in the desktop app only) and the recent folders, each filling the folder field. */
function FolderChoices({ form }: { form: StartForm }) {
  const recent = form.recentFolders.value;
  const dialog = canPickFolder();
  if (!dialog && recent.length === 0) return null;
  const folders = (
        <div class="recent-folders" role="group" aria-label="Recent folders">
          {recent.length <= 2 && <span class="muted">Recent:</span>}
          <ul>
            {recent.map((folder) => (
              <li>
                <button type="button" class={folder === form.cwd.value.trim() ? "current" : undefined} title={folder} onClick={() => void form.chooseFolder(folder)}>
                  {folder}
                </button>
              </li>
            ))}
          </ul>
        </div>
  );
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
        recent.length > 2 ? <details><summary>Recent folders ({recent.length})</summary>{folders}</details> : folders
      )}
    </div>
  );
}
