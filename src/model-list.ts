import { getModels } from "@mariozechner/pi-ai";
import { CODEX, listCodexModels } from "./codex.ts";
import { COPILOT, listCopilotModels } from "./copilot.ts";
import { apiKeyFor, GatewayError, listedContextLimit, type ContextLimit, type ProviderName } from "./gateway.ts";

/** A model a session can start on, with the context limit it would measure its share against. */
export type ListedModel = { id: string; name: string; contextLimit: ContextLimit | null };

/**
 * A provider's models, from the same sources as `qm models`: Copilot's and
 * Codex's listings for the account (hidden Codex models left out), and Pi's
 * table for the Anthropic API, which has no listing. Used by the app's
 * new-session form and by the start choices after a Handoff. Copilot models
 * the account's policy disables are left out.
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
      contextLimit: listedContextLimit(COPILOT, m) ?? null,
    }));
  }
  if (provider === CODEX) {
    return (await listCodexModels())
      .filter((m) => !m.hidden)
      .map((m) => ({
        id: m.id,
        name: m.name,
        contextLimit: listedContextLimit(CODEX, m) ?? null,
      }));
  }
  if (!apiKeyFor(provider)) throw new GatewayError(`no credentials for ${provider}. Run: qm login ${provider}`);
  return getModels(provider).map((m) => ({
    id: m.id,
    name: m.name,
    contextLimit: { tokens: m.contextWindow, source: `Pi's ${provider} model table` },
  }));
}
