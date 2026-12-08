import { getModels } from "@mariozechner/pi-ai";
import { CODEX, CodexError, listCodexModels } from "../codex.ts";
import { COPILOT, CopilotError, listCopilotModels } from "../copilot.ts";
import { apiKeyFor, isProvider, PROVIDERS, type ContextLimit, type ProviderName } from "../gateway.ts";
import { loginCommand } from "./live-api.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Providers and their models, for the new-session form:
 *
 *   GET /api/providers               { providers: [{ name, login }] }
 *   GET /api/providers/:name/models  { provider, models: [{ id, name, contextLimit: { tokens, source } | null }] }
 *
 * Models come from the same sources as `qm models`: Copilot's and Codex's
 * listings for the account (hidden Codex models left out), and Pi's table for
 * the Anthropic API, which has no listing. The context limit is the one a
 * session on that model would measure its context share against. With no
 * login the answer is 409 `{ error, login }`, `login` being the command to run.
 */

export type ListedModel = { id: string; name: string; contextLimit: ContextLimit | null };

async function modelsOf(provider: ProviderName): Promise<ListedModel[]> {
  if (provider === COPILOT) {
    return (await listCopilotModels()).map((m) => ({
      id: m.id,
      name: m.name,
      // As `connect` chooses it: Copilot refuses a prompt over max_prompt_tokens.
      contextLimit: m.maxPromptTokens
        ? { tokens: m.maxPromptTokens, source: "Copilot model listing: max_prompt_tokens" }
        : m.contextWindow
          ? { tokens: m.contextWindow, source: "Copilot model listing: max_context_window_tokens" }
          : null,
    }));
  }
  if (provider === CODEX) {
    return (await listCodexModels())
      .filter((m) => !m.hidden)
      .map((m) => ({
        id: m.id,
        name: m.name,
        contextLimit: m.contextWindow ? { tokens: m.contextWindow, source: "Codex model listing: context_window" } : null,
      }));
  }
  if (!apiKeyFor(provider)) throw new ApiError(409, `no credentials for ${provider}. Run: qm login ${provider}`, { login: `qm login ${provider}` });
  return getModels(provider).map((m) => ({
    id: m.id,
    name: m.name,
    contextLimit: { tokens: m.contextWindow, source: `Pi's ${provider} model table` },
  }));
}

export function addProviderRoutes(router: Router): void {
  router.get("/api/providers", () => json({ providers: PROVIDERS.map((name) => ({ name, login: `qm login ${name}` })) }));

  router.get("/api/providers/:name/models", async ({ params }) => {
    const provider = params.name!;
    if (!isProvider(provider)) throw new ApiError(404, `unknown provider "${provider}". Known: ${PROVIDERS.join(", ")}`);
    try {
      return json({ provider, models: await modelsOf(provider) });
    } catch (error) {
      if (!(error instanceof CopilotError || error instanceof CodexError)) throw error;
      const login = loginCommand(error.message);
      // No login is the developer's to fix; anything else is the provider's answer.
      throw new ApiError(login ? 409 : 502, error.message, login ? { login } : {});
    }
  });
}
