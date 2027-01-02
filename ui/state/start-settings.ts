/**
 * The settings a session starts with (provider, model, project folder and
 * permission level), as the new-session form and the Handoff panel hold them.
 * The model list is the provider's, each with its context limit.
 */
import { computed, signal, type Signal } from "@preact/signals";
import { api } from "../api.ts";
import { count, messageOf } from "../format.ts";

/** The settings a session starts with, as a client gives them. */
export type StartSettings = { bot?: import("../../src/bot-names.ts").BotName; provider: string; model: string; cwd: string; permissionLevel: string; thinking?: string; contextWindow?: number; workIn?: WorkIn };

/** Where a new session works: its folder, or a new worktree of it (milestone eight, ticket 07). */
export type WorkIn = "folder" | "worktree";

/** What `GET /api/work-in` says of a folder: its git facts (null outside git), the default place to work and why. */
export type WorkInOffer = { git: { root: string; branch: string | null; head: string | null; worktreeOf?: string } | null; workIn: WorkIn; reason: string; writers: string[]; creates?: boolean };

/**
 * A folder's check before Start (`GET /api/work-in`): under way, done (`offer`), not there or not a full path
 * (`missing`, with the `problem` to show), or not answered (`unchecked`: the core checks it again at Start).
 */
export type FolderCheck = { folder: string; state: "checking" | "ready" | "missing" | "unchecked"; offer?: WorkInOffer; problem?: string };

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

export class StartForm {
  readonly provider = signal("");
  readonly connected = new Set<string>();
  private defaultsRequest = 0;
  private modelsRequest = 0;
  readonly models = signal<ModelOption[]>([]);
  readonly model = signal("");
  readonly cwd = signal("");
  /** Where a session works when no project is chosen (`GET /api/start-defaults`); empty until the core says. */
  readonly defaultFolder = signal("");
  /** The settings' level, or the old session's in a Handoff: shown, never chosen here (ADR-0032). */
  readonly customBots = signal<{ id: string; label: string }[]>([]);
  readonly bot = signal<StartSettings["bot"]>(undefined);
  readonly permissionLevel = signal("ask");
  /** Whether commands run in the sandbox, by the user's settings. */
  readonly sandbox = signal(false);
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
  /** The last folder check asked for (`loadWorkIn`), named by the folder it is for. The Handoff panel never asks. */
  readonly folderCheck = signal<FolderCheck | undefined>(undefined);
  /**
   * The check of the folder in the field now: one for another folder, or still under way, is "checking",
   * so an answer for the folder typed before is never shown or sent for this one (a slow drive).
   */
  readonly place = computed<FolderCheck | undefined>(() => {
    const folder = this.cwd.value.trim();
    if (!folder) return undefined;
    const check = this.folderCheck.value;
    return check?.folder === folder ? check : { folder, state: "checking" };
  });
  /** What the core says of the folder in the field, when it is a git folder and its check is done. */
  readonly workInOffer = computed(() => {
    const place = this.place.value;
    return place?.state === "ready" && place.offer?.git ? place.offer : undefined;
  });
  /** The folders sessions were last started in, most recent first (`GET /api/folders/recent`). */
  readonly recentFolders = signal<string[]>([]);
  /**
   * The form follows the settings' defaults (`GET /api/start-defaults`): the
   * new-session form does, the Handoff panel (whose defaults are the old
   * session's) does not. A field the developer has changed is theirs.
   */
  followsSettings = false;
  /** The provider or model, or the thinking level was changed by hand: settings no longer move it. */
  touched = { model: false, thinking: false, workIn: false };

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
    let defaults: { provider: string | null; model: string | null; permissionLevel: string; sandbox?: boolean; thinking?: string; projectFolder?: string };
    try {
      defaults = await api(`/api/start-defaults${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`);
    } catch (error) {
      if (request === this.defaultsRequest) this.problem.value = messageOf(error);
      return;
    }
    if (defaults.projectFolder) this.defaultFolder.value = defaults.projectFolder;
    if (request !== this.defaultsRequest || (cwd ?? "") !== this.cwd.value.trim()) return;
    this.permissionLevel.value = defaults.permissionLevel;
    this.sandbox.value = defaults.sandbox === true;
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
    const last = this.folderCheck.peek();
    // Asked already, unless it was missing then: it may be there now.
    if (last?.folder === folder && last.state !== "missing") return;
    if (!folder) { this.folderCheck.value = undefined; return; }
    const asked: FolderCheck = { folder, state: "checking" };
    this.folderCheck.value = asked;
    let next: FolderCheck;
    try {
      const offer = await api<WorkInOffer & { exists?: boolean; problem?: string }>(`/api/work-in?cwd=${encodeURIComponent(folder)}`);
      next = offer.exists === false ? { folder, state: "missing", problem: offer.problem ?? `The folder ${folder} does not exist.` } : { folder, state: "ready", offer };
    } catch (error) {
      // The core will check again at Start: say so rather than guess.
      next = { folder, state: "unchecked", problem: messageOf(error) };
    }
    // Another folder was typed meanwhile: its answer wins.
    if (this.folderCheck.peek() !== asked) return;
    this.folderCheck.value = next;
    const offer = next.offer;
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
      ...(this.bot.value ? { bot: this.bot.value } : {}),
      ...(thinking !== undefined ? { thinking } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      // Recheck an untouched folder at launch; never downgrade a promised worktree.
      ...(this.workInOffer.value && (this.touched.workIn || this.workIn.value === "worktree") ? { workIn: this.workIn.value } : {}),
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
  const [custom, { providers }, recent] = await Promise.all([
    api("/api/bots/names").catch(() => []),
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
  form.customBots.value = custom;
  if (defaults) {
    form.cwd.value = defaults.cwd;
    form.permissionLevel.value = defaults.permissionLevel;
    // The thinking level is the folder's settings': a Handoff carries none of its own.
    const settings = await api(`/api/start-defaults?cwd=${encodeURIComponent(defaults.cwd)}`).catch(() => undefined);
    form.sandbox.value = settings?.sandbox === true;
    if (settings?.thinking && THINKING_ORDER.includes(settings.thinking)) form.wantedThinking.value = settings.thinking;
    await form.chooseProvider(defaults.provider, defaults.model);
  } else {
    form.followsSettings = true;
    await form.applyDefaults();
    if (!form.provider.value && form.connected.size === 1) await form.chooseProvider([...form.connected][0]!);
  }
  return form;
}
