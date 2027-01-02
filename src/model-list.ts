import { getModels, type Api, type Model } from "@mariozechner/pi-ai";
import { CODEX, listCodexModels } from "./codex.ts";
import { COPILOT, listCopilotModels } from "./copilot.ts";
import {
  anthropicWindows,
  apiKeyFor,
  codexModel,
  codexWindows,
  copilotModel,
  copilotWindows,
  GatewayError,
  listedContextLimit,
  thinkingLevelsOf,
  type ContextLimit,
  type ProviderName,
} from "./gateway.ts";

/**
 * A model a session can start on, or switch to (ADR-0018): the context limit
 * it would measure its context share against by default, the context windows
 * it may be measured against instead (`contextWindows`, from the model's own
 * data, smallest first), and the thinking levels Pi sends it (`off` alone for
 * a model that cannot reason).
 */
export type ListedModel = { id: string; name: string; contextLimit: ContextLimit | null; contextWindows: ContextLimit[]; thinkingLevels: string[] };

/** Claude's families, the one to start with first: Sonnet is the everyday one. */
const FAMILIES = ["sonnet", "opus", "haiku"];

/**
 * Anthropic's models with the one to start with first, as Codex lists its own: a form with nothing chosen takes
 * the first. By family, newest first, a name that follows the newest release before a dated one.
 */
export function anthropicOrder<T extends { id: string }>(models: readonly T[]): T[] {
  const rank = ({ id }: T) => {
    const family = FAMILIES.findIndex((name) => id.includes(name));
    const [major = 0, minor = 0] = (id.replace(/-(\d{8}|latest)$/, "").match(/\d+/g) ?? []).map(Number);
    return [family < 0 ? FAMILIES.length : family, -major, -minor, /\d{8}$/.test(id) ? 1 : 0];
  };
  return models.map((model) => ({ model, by: rank(model) }))
    .sort((a, b) => a.by.map((value, i) => value - b.by[i]!).find((difference) => difference !== 0) ?? a.model.id.localeCompare(b.model.id))
    .map(({ model }) => model);
}

/**
 * A provider's models, from the same sources as `qm models`: Copilot's and
 * Codex's listings for the account (hidden Codex models left out), and Pi's
 * table for the Anthropic API, which has no listing. Used by the app's
 * new-session form, its model menu, and by the start choices after a Handoff.
 * Copilot models the account's policy disables are left out.
 *
 * Throws `CopilotError` or `CodexError` as their listings do, and
 * `GatewayError` when there is no Anthropic API key.
 */
export async function listModels(provider: ProviderName): Promise<ListedModel[]> {
  if (provider === COPILOT) {
    // A model the account's policy disables would be refused at its first request;
    // `qm models` still lists it, marked, for the developer to enable it in Copilot's settings.
    return (await listCopilotModels()).filter((m) => m.policy !== "disabled").map((m) => ({
      id: m.id,
      name: m.name,
      contextLimit: copilotWindows(m).find((window) => window.tier === "default") ?? null,
      contextWindows: copilotWindows(m),
      thinkingLevels: thinkingLevelsOf(copilotModel(m.id, "", m)),
    }));
  }
  if (provider === CODEX) {
    return (await listCodexModels())
      .filter((m) => !m.hidden)
      .map((m) => ({
        id: m.id,
        name: m.name,
        contextLimit: listedContextLimit(CODEX, m) ?? null,
        contextWindows: codexWindows(m.id, m),
        thinkingLevels: thinkingLevelsOf(codexModel(m.id)),
      }));
  }
  if (!apiKeyFor(provider)) throw new GatewayError(`no credentials for ${provider}. Run: qm login ${provider}`);
  const models = getModels(provider) as Model<Api>[];
  return (provider === "anthropic" ? anthropicOrder(models) : models).map((m) => ({
    id: m.id,
    name: m.name,
    contextLimit: { tokens: m.contextWindow, source: `Pi's ${provider} model table` },
    contextWindows: provider === "anthropic" ? anthropicWindows(m.id) : [{ tokens: m.contextWindow, source: `Pi's ${provider} model table` }],
    thinkingLevels: thinkingLevelsOf(m as Model<Api>),
  }));
}
