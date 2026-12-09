import { CodexError } from "../codex.ts";
import { CopilotError } from "../copilot.ts";
import { GatewayError, isProvider, PROVIDERS } from "../gateway.ts";
import { listModels } from "../model-list.ts";
import { loginCommand } from "./live-api.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Providers and their models, for the new-session form:
 *
 *   GET /api/providers               { providers: [{ name, login }] }
 *   GET /api/providers/:name/models  { provider, models: [{ id, name, contextLimit: { tokens, source } | null }] }
 *
 * Models come from `listModels` (`src/model-list.ts`), the same sources as
 * `qm models`. The context limit is the one a session on that model would
 * measure its context share against. With no login the answer is 409
 * `{ error, login }`, `login` being the command to run.
 */

export function addProviderRoutes(router: Router): void {
  router.get("/api/providers", () => json({ providers: PROVIDERS.map((name) => ({ name, login: `qm login ${name}` })) }));

  router.get("/api/providers/:name/models", async ({ params }) => {
    const provider = params.name!;
    if (!isProvider(provider)) throw new ApiError(404, `unknown provider "${provider}". Known: ${PROVIDERS.join(", ")}`);
    try {
      return json({ provider, models: await listModels(provider) });
    } catch (error) {
      // Only an API-key provider fails with GatewayError here: it has no key.
      if (error instanceof GatewayError) throw new ApiError(409, error.message, { login: `qm login ${provider}` });
      if (!(error instanceof CopilotError || error instanceof CodexError)) throw error;
      const login = loginCommand(error.message);
      // No login is the developer's to fix; anything else is the provider's answer.
      throw new ApiError(login ? 409 : 502, error.message, login ? { login } : {});
    }
  });
}
