/**
 * The settings a session starts with (provider, model, project folder and
 * permission level), as the new-session form and the Handoff panel hold them.
 * The model list is the provider's, each with its context limit.
 */
import { signal, type Signal } from "@preact/signals";
import { api } from "../api.ts";
import { count, messageOf } from "../format.ts";

/** The settings a session starts with, as a client gives them. */
export type StartSettings = { provider: string; model: string; cwd: string; permissionLevel: string };

/** A line for problems: undefined when there is none. */
export type Problem = Signal<string | undefined>;

export type ModelOption = { id: string; label: string };

/**
 * The permission levels the settings may preselect. The form also offers
 * yolo, but only when chosen by hand (or kept from a yolo session's Handoff):
 * a session that runs everything unasked is never a default's surprise.
 */
export const PERMISSION_LEVELS = ["ask", "allow-edits"];

export class StartForm {
  readonly provider = signal("");
  readonly models = signal<ModelOption[]>([]);
  readonly model = signal("");
  readonly cwd = signal("");
  readonly permissionLevel = signal("ask");
  /** The folders sessions were last started in, most recent first (`GET /api/folders/recent`). */
  readonly recentFolders = signal<string[]>([]);
  /**
   * The form follows the settings' defaults (`GET /api/start-defaults`): the
   * new-session form does, the Handoff panel (whose defaults are the old
   * session's) does not. A field the developer has changed is theirs.
   */
  followsSettings = false;
  /** The provider or model, or the permission level, was changed by hand: settings no longer move it. */
  touched = { model: false, permissionLevel: false };

  constructor(
    readonly providers: string[],
    private readonly problem: Problem,
  ) {}

  /**
   * Preselect the settings' default provider, model and permission level, the
   * project's when `cwd` is given (its `.quartermaster/config.json` applies),
   * leaving alone any field changed by hand. A broken config file is told on
   * the problem line.
   */
  async applyDefaults(cwd?: string): Promise<void> {
    let defaults: { provider: string | null; model: string | null; permissionLevel: string };
    try {
      defaults = await api(`/api/start-defaults${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`);
    } catch (error) {
      this.problem.value = messageOf(error);
      return;
    }
    if (!this.touched.permissionLevel && PERMISSION_LEVELS.includes(defaults.permissionLevel)) this.permissionLevel.value = defaults.permissionLevel;
    if (this.touched.model || !defaults.provider || !this.providers.includes(defaults.provider)) return;
    if (defaults.provider === this.provider.value && (!defaults.model || defaults.model === this.model.value)) return;
    await this.chooseProvider(defaults.provider, defaults.model ?? undefined);
  }

  /** A folder picked (from the dialog or the recent folders): the project's defaults follow it. */
  async chooseFolder(folder: string): Promise<void> {
    this.cwd.value = folder;
    if (this.followsSettings) await this.applyDefaults(folder);
  }

  /** Pick a provider and list its models; `chosen` is kept even when the listing leaves it out (such as a hidden one). */
  async chooseProvider(name: string, chosen?: string): Promise<void> {
    this.provider.value = name;
    this.models.value = [];
    this.model.value = "";
    this.problem.value = undefined;
    if (!name) return;
    let models: ModelOption[] = [];
    try {
      const listed = await api(`/api/providers/${encodeURIComponent(name)}/models`);
      models = listed.models.map((m: any) => ({
        id: m.id,
        label: m.contextLimit ? `${m.id} (${count(m.contextLimit.tokens)} tokens)` : `${m.id} (limit unknown)`,
      }));
    } catch (error) {
      // A missing login names the command that logs in.
      this.problem.value = messageOf(error);
    }
    // Another provider was picked meanwhile: its listing wins.
    if (this.provider.value !== name) return;
    if (chosen && !models.some((m) => m.id === chosen)) models.push({ id: chosen, label: chosen });
    this.models.value = models;
    // As a select does: the first model unless one was chosen.
    this.model.value = chosen ?? models[0]?.id ?? "";
  }

  values(): StartSettings {
    return { provider: this.provider.value, model: this.model.value, cwd: this.cwd.value.trim(), permissionLevel: this.permissionLevel.value };
  }
}

/**
 * The form with the core's providers and the recent folders. With
 * `defaults`, each field starts at its value (and the provider's models are
 * listed); without, the settings' default provider, model and permission
 * level are preselected and followed as a folder is picked.
 */
export async function startForm(problem: Problem, defaults?: StartSettings): Promise<StartForm> {
  const [{ providers }, recent] = await Promise.all([
    api("/api/providers"),
    api("/api/folders/recent").then(
      (read) => read.folders as string[],
      () => [],
    ),
  ]);
  const form = new StartForm(
    providers.map((p: any) => p.name as string),
    problem,
  );
  form.recentFolders.value = recent;
  if (defaults) {
    form.cwd.value = defaults.cwd;
    form.permissionLevel.value = defaults.permissionLevel;
    await form.chooseProvider(defaults.provider, defaults.model);
  } else {
    form.followsSettings = true;
    await form.applyDefaults();
  }
  return form;
}
