import { getCredential } from "./credentials.ts";
import { CODEX } from "./codex.ts";
import { COPILOT } from "./copilot.ts";
import { isProvider, PROVIDERS, type ProviderName } from "./gateway.ts";

/**
 * Model routing (milestone twelve, ADR-0026): roles, a pinned model and fallbacks, all
 * settings (`models`, layered as every setting is, ADR-0012). Pure, apart from `loggedIn`.
 *
 *   models.roles      { [role]: "provider/model" }: a role names a kind of work (`explore`,
 *                     `implement`, `review`, or any name) and the model that does it. Replaced whole.
 *   models.pin        "provider/model" or null: one model for every role and every default.
 *   models.fallbacks  [{ from, to, on? }]: when a request to `from` (a role or provider/model)
 *                     still fails with a rate limit or an overload after the gateway's retries, the
 *                     next request goes to `to`. `on` defaults to both kinds. Replaced whole.
 *
 * A choice is a role name or `provider/model`. A role resolves through the pin first, then
 * `models.roles`; `provider/model` stands as written: the developer or the chief named it.
 */

/** The kinds of provider failure a fallback may be taken on: nothing else ever falls back. */
export const LIMIT_KINDS = ["rate_limit", "overloaded"] as const;
export type LimitKind = (typeof LIMIT_KINDS)[number];

/** The roles the documentation names; `models.roles` may name others. */
export const SUGGESTED_ROLES = ["explore", "implement", "review"] as const;

/** The role a new session's own model is, unless one is chosen. */
export const DEFAULT_ROLE = "implement";

export type FallbackRule = { from: string; to: string; on?: LimitKind[] };
export const OBJECTIVES = ["economy", "balanced", "quality"] as const;
export type Objective = typeof OBJECTIVES[number];
export type AutoCandidate = { model: string; run: string };

/** The user pairs each approved destination with a specific evaluation.
 * A run file cannot authorise a provider or change its model. */
export function autoProblem(value: unknown): string | undefined {
  if (value === null) return;
  if (!Array.isArray(value) || !value.length) return "must be a non-empty list of approved models with run IDs, or null";
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item.model !== "string" || typeof item.run !== "string" || !/^[A-Za-z0-9_-]+$/.test(item.run)
      || Object.keys(item).some(k => k !== "model" && k !== "run")) return "needs model and run for each candidate";
    const spec = parseModelSpec(item.model);
    if ("problem" in spec || specText(spec) !== item.model || seen.has(item.model)) return "needs distinct provider/model entries";
    seen.add(item.model);
  }
}

export type ModelsSettings = { auto?: AutoCandidate[] | null; roles: Record<string, string>; pin: string | null; fallbacks: FallbackRule[] };

export const DEFAULT_MODELS: ModelsSettings = { auto: null, roles: {}, pin: null, fallbacks: [] };

/** A model as `provider/model`. */
export type ModelSpec = { provider: ProviderName; model: string };

/** A choice resolved: the model, and the role it was chosen by (`pinned` when the pin answered for the role). */
export type ResolvedModel = ModelSpec & { role?: string; pinned?: true };

/** A rate limit or overload that outlasted the gateway's retries, as a fallback records it. */
export type LimitError = { kind: LimitKind; status: number | null; message: string };

/** Why a model changed (ADR-0026): every `model_changed` records one. A record from before has none: the developer's. */
export type SwitchReason =
  | { kind: "developer" }
  | { kind: "role"; role: string }
  | { kind: "fallback"; from: string; to: string; role?: string; error: LimitError }
  | { kind: "auto"; objective: Objective; note: string; run: string; estimate: number; unit: string; notional: boolean }
  | { kind: "budget" };

/** `provider/model` as one string. */
export const specText = (spec: { provider: string; model: string }) => `${spec.provider}/${spec.model}`;

const ROLE_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** Whether `name` can name a role: a letter, then letters, digits, `-` or `_` (no `/`). */
export const isRoleName = (name: string) => ROLE_NAME.test(name);

/**
 * `provider/model` read: the provider before the first `/`, the model id after it, which may hold
 * more slashes. A problem in words when it is not one: no slash, an empty part, or no such provider.
 */
export function parseModelSpec(spec: string): ModelSpec | { problem: string } {
  const at = spec.indexOf("/");
  const provider = at < 0 ? "" : spec.slice(0, at).trim();
  const model = at < 0 ? "" : spec.slice(at + 1).trim();
  if (!provider || !model) return { problem: `"${spec}" is not provider/model, such as anthropic/claude-sonnet-4-5` };
  if (!isProvider(provider)) return { problem: `"${spec}" names no provider qm has (${PROVIDERS.join(", ")})` };
  return { provider, model };
}

/**
 * A role name or `provider/model`, resolved against the settings: `provider/model` as written; a role
 * through the pin, else `models.roles`. A problem in words for a role the settings do not map.
 */
export function resolveModel(choice: string, models: ModelsSettings): ResolvedModel | { problem: string } {
  const name = choice.trim();
  if (name.includes("/")) return parseModelSpec(name);
  if (!isRoleName(name)) return { problem: `"${choice}" is neither a role nor provider/model, such as anthropic/claude-sonnet-4-5` };
  if (models.pin) {
    const pinned = parseModelSpec(models.pin);
    return "problem" in pinned ? pinned : { ...pinned, role: name, pinned: true };
  }
  const mapped = models.roles[name];
  if (mapped === undefined) {
    const known = Object.keys(models.roles);
    return {
      problem:
        `"${name}" is not a role the settings map to a model` +
        (known.length > 0 ? ` (they map ${known.join(", ")})` : ' (set "models.roles", such as { "explore": "anthropic/claude-haiku-4-5" })') +
        ", nor provider/model",
    };
  }
  const spec = parseModelSpec(mapped);
  return "problem" in spec ? spec : { ...spec, role: name };
}

/**
 * The model a new session starts on when none is chosen: the pin; else the `implement` role; else
 * the `provider` and `model` settings. Undefined when none of them says.
 */
export function defaultModel(settings: { provider: ProviderName | null; model: string | null; models: ModelsSettings }): ResolvedModel | undefined {
  const { models } = settings;
  if (models.pin || models.roles[DEFAULT_ROLE] !== undefined) {
    const resolved = resolveModel(DEFAULT_ROLE, models);
    if (!("problem" in resolved)) return resolved;
  }
  return settings.provider && settings.model ? { provider: settings.provider, model: settings.model } : undefined;
}

/** Every role the settings map, resolved (through the pin, when there is one), in the settings' order. */
export function roleList(models: ModelsSettings): (ResolvedModel & { role: string })[] {
  return Object.keys(models.roles).flatMap((role) => {
    const resolved = resolveModel(role, models);
    return "problem" in resolved ? [] : [{ ...resolved, role }];
  });
}

/**
 * The models to fall back to from `current` (running for `role`, if one) on a failure of `kind`, in the
 * settings' order: each rule whose `from` is the current model or its role and whose `on` has the kind,
 * its `to` resolved. `tried` are left out, so a chain of fallbacks never comes back round.
 */
export function fallbacksFor(current: ModelSpec, role: string | undefined, kind: LimitKind, models: ModelsSettings, tried: readonly string[] = []): ResolvedModel[] {
  const here = specText(current);
  const found: ResolvedModel[] = [];
  for (const rule of models.fallbacks) {
    const from = rule.from.trim();
    if (from !== here && (role === undefined || from !== role)) continue;
    if (!(rule.on ?? LIMIT_KINDS).includes(kind)) continue;
    const to = resolveModel(rule.to, models);
    if ("problem" in to) continue;
    const text = specText(to);
    if (text === here || tried.includes(text) || found.some((each) => specText(each) === text)) continue;
    // A fallback keeps the role it stands in for.
    const keptRole = to.role ?? role;
    found.push({ provider: to.provider, model: to.model, ...(keptRole !== undefined ? { role: keptRole } : {}) });
  }
  return found;
}

/** Whether the credential store holds a login for `provider`: a fallback never goes to one that has none. */
export function loggedIn(provider: ProviderName): boolean {
  const kind = getCredential(provider)?.kind;
  return provider === COPILOT ? kind === "copilot" : provider === CODEX ? kind === "codex" : kind === "api-key";
}

/** The switch's words after "Switched to …" (the exchange's quiet line): " for the explore role", " after a rate limit on …". */
export function reasonText(reason: SwitchReason | undefined): string {
  if (!reason) return "";
  switch (reason.kind) {
    case "role":
      return ` for the ${reason.role} role`;
    case "fallback":
      return ` after ${reason.error.kind === "overloaded" ? "an overload" : "a rate limit"} on ${reason.from}`;
    case "auto":
      return " · Auto · " + reason.note;
    case "budget":
      return " for the budget";
    default:
      return "";
  }
}

/** A recorded `reason`, read; undefined for one that is not (a record from before). */
export function readReason(value: unknown): SwitchReason | undefined {
  const reason = value as { kind?: unknown; role?: unknown; from?: unknown; to?: unknown; error?: unknown } | undefined;
  if (!reason || typeof reason !== "object") return undefined;
  if (reason.kind === "auto" && typeof (reason as { note?: unknown }).note === "string") return value as SwitchReason;
  if (reason.kind === "developer" || reason.kind === "budget") return { kind: reason.kind };
  if (reason.kind === "role" && typeof reason.role === "string") return { kind: "role", role: reason.role };
  if (reason.kind === "fallback" && typeof reason.from === "string" && typeof reason.to === "string" && typeof reason.error === "object" && reason.error) {
    return value as SwitchReason;
  }
  return undefined;
}

/** The role a reason leaves the session on: a role switch's, a fallback's; none after the developer's own pick. */
export function roleOf(reason: SwitchReason | undefined): string | undefined {
  if (reason?.kind === "role") return reason.role;
  if (reason?.kind === "fallback") return reason.role;
  return undefined;
}

// ------------------------------------------------------------- settings checks

/** A parse problem without its leading quoted value: "names no provider qm has (…)". */
const withoutValue = (problem: string) => problem.replace(/^"[^"]*" /, "");

/** What is wrong with `models.roles`, in the settings loader's words; undefined when it is right. */
export function rolesProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return 'is not an object of roles, such as { "explore": "anthropic/claude-haiku-4-5" }';
  for (const [role, spec] of Object.entries(value)) {
    if (!isRoleName(role)) return `has a role "${role}" that is not a name (a letter, then letters, digits, - or _)`;
    if (typeof spec !== "string") return `has a role "${role}" that is not "provider/model"`;
    const parsed = parseModelSpec(spec);
    if ("problem" in parsed) return `has a role "${role}" that ${withoutValue(parsed.problem)}`;
  }
  return undefined;
}

/** What is wrong with `models.pin`; undefined when it is right. */
export function pinProblem(value: unknown): string | undefined {
  if (value === null) return undefined;
  if (typeof value !== "string") return 'is not "provider/model", or null for none';
  const parsed = parseModelSpec(value);
  return "problem" in parsed ? `${withoutValue(parsed.problem)}, or null for none` : undefined;
}

/** What is wrong with `models.fallbacks`; undefined when it is right. */
export function fallbacksProblem(value: unknown): string | undefined {
  const example = '[{ "from": "anthropic/claude-sonnet-4-5", "to": "copilot/claude-sonnet-4.5" }]';
  if (!Array.isArray(value)) return `is not a list of fallbacks, such as ${example}`;
  for (const [i, rule] of value.entries()) {
    const at = `has fallback ${i + 1}`;
    if (typeof rule !== "object" || rule === null || Array.isArray(rule)) return `${at} that is not { from, to, on? }, such as ${example}`;
    const { from, to, on, ...rest } = rule as Record<string, unknown>;
    const extra = Object.keys(rest);
    if (extra.length > 0) return `${at} with "${extra[0]}", which a fallback does not take (from, to, on)`;
    for (const [field, given] of [["from", from], ["to", to]] as const) {
      if (typeof given !== "string" || !given.trim()) return `${at} with no "${field}": a role or provider/model`;
      if (given.includes("/")) {
        const parsed = parseModelSpec(given);
        if ("problem" in parsed) return `${at} whose "${field}" ${withoutValue(parsed.problem)}`;
      } else if (!isRoleName(given.trim())) {
        return `${at} whose "${field}" is neither a role nor provider/model`;
      }
    }
    if (on !== undefined && (!Array.isArray(on) || on.length === 0 || !on.every((kind) => (LIMIT_KINDS as readonly unknown[]).includes(kind)))) {
      return `${at} whose "on" is not a list of ${LIMIT_KINDS.map((kind) => `"${kind}"`).join(" and ")}`;
    }
  }
  return undefined;
}
