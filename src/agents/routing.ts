import { listModels, type ListedModel } from "../model-list.ts";
import { parseModelSpec, resolveModel, specText, type ModelSpec, type ResolvedModel } from "../model-roles.ts";
import type { ProviderName } from "../providers.ts";
import type { LoadedSettings } from "../settings.ts";
import { canSearch } from "../web/search.ts";
import { rankings } from "./strengths.ts";
import type { AgentProfile } from "./profiles.ts";

export type WorkerRoute = ResolvedModel & { reason: string; providers: ProviderName[]; search: boolean };
export function routeProblem(spec: ModelSpec, providers: readonly ProviderName[], allowed: readonly string[] | null, search: boolean): string | undefined {
  if (allowed && !allowed.includes(specText(spec))) return "Model outside workers.allowedModels.";
  if (!providers.includes(spec.provider)) return `A worker stays on the chief's provider unless you allow ${spec.provider} in agents.providers.`;
  if (search && !canSearch(spec)) return `${spec.provider} cannot search the web.`;
}

const aliases: Record<string, string> = { explorer: "explore", developer: "implement", "code-reviewer": "review" };

/** Scoped to one delegation. Never contact a provider on behalf of a project setting alone. */
export function workerRouter(chief: ModelSpec, loaded: LoadedSettings, profiles: readonly AgentProfile[], list = listModels) {
  const { settings, sources } = loaded;
  const { workers, models, agents } = settings;
  const providers = new Set<ProviderName>([chief.provider, ...agents.providers]);
  const trust = (text: string) => {
    const spec = parseModelSpec(text);
    if (!("problem" in spec)) providers.add(spec.provider);
  };
  if (sources["models.pin"] === "user" && models.pin) trust(models.pin);
  if (sources["models.roles"] === "user") Object.values(models.roles).forEach(trust);
  if (sources["models.fallbacks"] === "user") for (const rule of models.fallbacks) { trust(rule.from); trust(rule.to); }
  for (const profile of profiles) if (profile.modelLayer === "user" && profile.model) trust(profile.model);
  const permitted = [...providers];
  const cache = new Map<ProviderName, Promise<ListedModel[]>>();
  function offered(provider: ProviderName) {
    if (!cache.has(provider)) cache.set(provider, list(provider));
    return cache.get(provider)!;
  }
  return async (agent: AgentProfile | undefined, jobModel: string | undefined, estimatedTokens: number, author?: string): Promise<WorkerRoute | { problem: string }> => {
    const search = !!agent?.tools?.includes("web_search");
    const check = (spec: ModelSpec) => routeProblem(spec, permitted, workers.allowedModels, search);
    const role = agent && (Object.hasOwn(models.roles, agent.name) ? agent.name : aliases[agent.name]);
    const mapped = role && Object.hasOwn(models.roles, role) ? role : undefined;
    const choice = agent?.model ?? jobModel ?? (agent ? models.pin ?? mapped : undefined);
    const finish = (spec: ResolvedModel, reason: string) => {
      const problem = check(spec);
      return problem ? { problem } : { ...spec, reason, providers: permitted, search };
    };
    if (choice) {
      const spec = resolveModel(choice, models);
      if ("problem" in spec) return spec;
      const route = finish(spec, agent?.model ? "profile pin" : jobModel ? "job" : models.pin ? "models.pin" : `role ${mapped}`);
      if ("problem" in route || specText(spec) === specText(chief)) return route;
      try {
        if (!(await offered(spec.provider)).some(m => m.id === spec.model)) return { problem: `${specText(spec)} is not a model ${spec.provider} offers here. Run: qm models` };
      } catch (error) { return { problem: `${specText(spec)}: ${error instanceof Error ? error.message : String(error)}` }; }
      return route;
    }
    if (!agent) return finish(chief, "chief");
    let same: ModelSpec | undefined;
    for (const provider of permitted) {
      if (search && !canSearch({ provider })) continue;
      const ids = agents.strengths[provider]?.[agent.strength] ?? rankings[provider][agent.strength];
      const candidates = ids.filter(model => !check({ provider, model }));
      if (!candidates.length) continue;
      let available: ListedModel[];
      try { available = await offered(provider); }
      catch { return finish(chief, "chief fallback: model listing failed"); }
      for (const model of candidates) {
        const match = available.find(m => m.id === model);
        if (!match || (match.contextLimit && match.contextLimit.tokens < 2 * estimatedTokens)) continue;
        if (specText({ provider, model }) !== author) return finish({ provider, model }, agent.strength);
        same = { provider, model };
      }
    }
    return same ? finish(same, agent.strength) : finish(chief, "chief fallback: no suitable model");
  };
}
