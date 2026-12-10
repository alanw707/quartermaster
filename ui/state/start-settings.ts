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

export class StartForm {
  readonly provider = signal("");
  readonly models = signal<ModelOption[]>([]);
  readonly model = signal("");
  readonly cwd = signal("");
  readonly permissionLevel = signal("ask");

  constructor(
    readonly providers: string[],
    private readonly problem: Problem,
  ) {}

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

/** The form with the core's providers; with `defaults`, each field starts at its value (and the provider's models are listed). */
export async function startForm(problem: Problem, defaults?: StartSettings): Promise<StartForm> {
  const { providers } = await api("/api/providers");
  const form = new StartForm(
    providers.map((p: any) => p.name as string),
    problem,
  );
  if (defaults) {
    form.cwd.value = defaults.cwd;
    form.permissionLevel.value = defaults.permissionLevel;
    await form.chooseProvider(defaults.provider, defaults.model);
  }
  return form;
}
