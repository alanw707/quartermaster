/**
 * The settings a session starts with (provider, model, project folder and
 * permission level), as the new-session form and the Handoff panel hold them.
 * The model list is the provider's, each with its context limit.
 */
import { computed, signal, type Signal } from "@preact/signals";
import { api } from "../api.ts";
import { count, messageOf } from "../format.ts";

/** The settings a session starts with, as a client gives them. */
export type StartSettings = { provider: string; model: string; cwd: string; permissionLevel: string; thinking?: string; contextWindow?: number; workIn?: WorkIn };

/** Where a new session works: its folder, or a new worktree of it (milestone eight, ticket 07). */
export type WorkIn = "folder" | "worktree";

/** What `GET /api/work-in` says of a folder: its git facts (null outside git), the default place to work and why. */
export type WorkInOffer = { git: { root: string; branch: string | null; head: string | null; worktreeOf?: string } | null; workIn: WorkIn; reason: string; writers: string[] };

/** A line for problems: undefined when there is none. */
export type Problem = Signal<string | undefined>;

/** A model as the form lists it, with the thinking levels it takes and the context windows it offers (ADR-0018). */
export type ModelOption = { id: string; label: string; thinkingLevels: string[]; contextWindows: number[]; defaultWindow?: number };

/** The thinking levels, least to most. */
export const THINKING_ORDER = ["off", "minimal", "low", "medium", "high", "xhigh"];

/** The level nearest `wanted` that the model takes: the highest one not above it, else its lowest. */
export function nearestLevel(wanted: string, levels: readonly string[]): string | undefined {
  const rank = (level: string) => THINKING_ORDER.indexOf(level);
  const sorted = [...levels].sort((a, b) => rank(a) - rank(b));
  return sorted.findLast((level) => rank(level) <= rank(wanted)) ?? sorted[0];
}

/**
 * The permission levels the settings may preselect. The form also offers
 * yolo, but only when chosen by hand (or kept from a yolo session's Handoff):
 * a session that runs everything unasked is never a default's surprise.
 */
export const PERMISSION_LEVELS = ["ask", "allow-edits"];

export class StartForm {
  readonly provider = signal("");
  readonly connected = new Set<string>();
  private defaultsRequest = 0;
  private modelsRequest = 0;
  readonly models = signal<ModelOption[]>([]);
  readonly model = signal("");
  readonly cwd = signal("");
  readonly permissionLevel = signal("ask");
  /**
   * The thinking level asked for: the settings', or the one picked by hand. Kept apart from the level in
   * effect, so a model that cannot think that hard does not lose it for the next model picked.
   */
  readonly wantedThinking = signal("medium");
  /** A context window picked by hand, in tokens; undefined for the model's default. */
  readonly wantedWindow = signal<number | undefined>(undefined);
  /** The model picked, as listed; undefined for one the listing leaves out. */
  readonly option = computed(() => this.models.value.find((m) => m.id === this.model.value));
  /** The levels the model takes; one or none for a model that does not think. */
  readonly thinkingLevels = computed(() => this.option.value?.thinkingLevels ?? []);
  /** The level the session would start with: the one asked for, as near as the model allows. */
  readonly thinking = computed(() => nearestLevel(this.wantedThinking.value, this.thinkingLevels.value));
  readonly contextWindows = computed(() => this.option.value?.contextWindows ?? []);
  /** The window the session would start with: the one picked when the model offers it, else its default. */
  readonly contextWindow = computed(() => {
    const picked = this.wantedWindow.value;
    return picked !== undefined && this.contextWindows.value.includes(picked) ? picked : this.option.value?.defaultWindow;
  });
  /** Where the session works; offered only for a git folder (`workInOffer`), by the new-session form. */
  readonly workIn = signal<WorkIn>("folder");
  /** What the core says of the folder typed: undefined until asked (the Handoff panel never asks). */
  readonly workInOffer = signal<WorkInOffer | undefined>(undefined);
  /** The folder `workInOffer` is for. */
  private workInFor: string | undefined;
  /** The folders sessions were last started in, most recent first (`GET /api/folders/recent`). */
  readonly recentFolders = signal<string[]>([]);
  /**
   * The form follows the settings' defaults (`GET /api/start-defaults`): the
   * new-session form does, the Handoff panel (whose defaults are the old
   * session's) does not. A field the developer has changed is theirs.
   */
  followsSettings = false;
  /** The provider or model, the permission level or the thinking level was changed by hand: settings no longer move it. */
  touched = { model: false, permissionLevel: false, thinking: false, workIn: false };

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
    const request = ++this.defaultsRequest;
    let defaults: { provider: string | null; model: string | null; permissionLevel: string; thinking?: string };
    try {
      defaults = await api(`/api/start-defaults${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`);
    } catch (error) {
      if (request === this.defaultsRequest) this.problem.value = messageOf(error);
      return;
    }
    if (request !== this.defaultsRequest || (cwd ?? "") !== this.cwd.value.trim()) return;
    if (!this.touched.permissionLevel && PERMISSION_LEVELS.includes(defaults.permissionLevel)) this.permissionLevel.value = defaults.permissionLevel;
    if (!this.touched.thinking) this.wantedThinking.value = defaults.thinking && THINKING_ORDER.includes(defaults.thinking) ? defaults.thinking : "medium";
    if (this.touched.model || !defaults.provider || !this.providers.includes(defaults.provider)) return;
    if (defaults.provider === this.provider.value && (!defaults.model || defaults.model === this.model.value)) return;
    await this.chooseProvider(defaults.provider, defaults.model ?? undefined);
  }

  /** A folder picked (from the dialog or the recent folders): the project's defaults follow it. */
  async chooseFolder(folder: string): Promise<void> {
    this.cwd.value = folder;
    if (this.followsSettings) await this.applyDefaults(folder);
  }

  /**
   * Ask the core where a session in `cwd` should work (`GET /api/work-in`): the choice is
   * offered for a git folder, its default followed until the developer picks one by hand.
   */
  async loadWorkIn(cwd: string): Promise<void> {
    const folder = cwd.trim();
    if (folder === this.workInFor) return;
    this.workInFor = folder;
    let offer: WorkInOffer | undefined;
    try {
      offer = folder ? await api(`/api/work-in?cwd=${encodeURIComponent(folder)}`) : undefined;
    } catch {
      offer = undefined;
    }
    // Another folder was typed meanwhile: its answer wins.
    if (this.workInFor !== folder) return;
    this.workInOffer.value = offer?.git ? offer : undefined;
    if (!offer?.git) this.workIn.value = "folder";
    else if (!this.touched.workIn) this.workIn.value = offer.workIn;
  }

  /** Pick a provider and list its models; `chosen` is kept even when the listing leaves it out (such as a hidden one). */
  async chooseProvider(name: string, chosen?: string): Promise<void> {
    const request = ++this.modelsRequest;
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
        thinkingLevels: m.thinkingLevels ?? [],
        contextWindows: (m.contextWindows ?? []).map((window: any) => window.tokens as number),
        ...(m.contextLimit ? { defaultWindow: m.contextLimit.tokens as number } : {}),
      }));
    } catch (error) {
      if (request !== this.modelsRequest) return;
      // A missing login names the command that logs in.
      this.problem.value = messageOf(error);
    }
    // Another provider was picked meanwhile: its listing wins.
    if (request !== this.modelsRequest || this.provider.value !== name) return;
    if (chosen && !models.some((m) => m.id === chosen)) models.push({ id: chosen, label: chosen, thinkingLevels: [], contextWindows: [] });
    this.models.value = models;
    // As a select does: the first model unless one was chosen.
    this.model.value = chosen ?? models[0]?.id ?? "";
  }

  /**
   * What the start is sent. The thinking level only for a model with levels to choose from, and the
   * context window only when the model offers a choice: left out, the core applies the settings' level
   * and the model's default window, which is also right for a model the listing left out.
   */
  values(): StartSettings {
    const thinking = this.thinkingLevels.value.length > 1 ? this.thinking.value : undefined;
    const contextWindow = this.contextWindows.value.length > 1 ? this.contextWindow.value : undefined;
    return {
      provider: this.provider.value,
      model: this.model.value,
      cwd: this.cwd.value.trim(),
      permissionLevel: this.permissionLevel.value,
      ...(thinking !== undefined ? { thinking } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      // Recheck an untouched folder at launch; never downgrade a promised worktree.
      ...(this.workInFor === this.cwd.value.trim() && this.workInOffer.value && (this.touched.workIn || this.workIn.value === "worktree") ? { workIn: this.workIn.value } : {}),
    };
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
  for (const entry of providers) if (entry.loggedIn) form.connected.add(entry.name);
  form.recentFolders.value = recent;
  if (defaults) {
    form.cwd.value = defaults.cwd;
    form.permissionLevel.value = defaults.permissionLevel;
    // The thinking level is the folder's settings': a Handoff carries none of its own.
    const settings = await api(`/api/start-defaults?cwd=${encodeURIComponent(defaults.cwd)}`).catch(() => undefined);
    if (settings?.thinking && THINKING_ORDER.includes(settings.thinking)) form.wantedThinking.value = settings.thinking;
    await form.chooseProvider(defaults.provider, defaults.model);
  } else {
    form.followsSettings = true;
    await form.applyDefaults();
    if (!form.provider.value && form.connected.size === 1) await form.chooseProvider([...form.connected][0]!);
  }
  return form;
}
