import { CodexError } from "../codex.ts";
import { CopilotError } from "../copilot.ts";
import { GatewayError, isProvider, PROVIDERS, type ProviderName } from "../gateway.ts";
import { listModels } from "../model-list.ts";
import { body, loginCommand } from "./live-api.ts";
import { LOGIN_METHODS, type Logins } from "./logins.ts";
import { ApiError, json, type Router } from "./router.ts";

/**
 * Providers, their logins (the Providers screen) and their models (the
 * new-session form):
 *
 *   GET  /api/providers                     { providers: [{ name, login, method, loggedIn, enterpriseDomain?, flow }] }
 *   GET  /api/providers/:name/models        { provider, models: [{ id, name, contextLimit: { tokens, source } | null,
 *                                             contextWindows: [{ tokens, source }], thinkingLevels: ["off", ...] }] }
 *                                           `contextWindows` and `thinkingLevels`: what a session may switch to on it (ADR-0018)
 *   POST /api/providers/:name/login         { enterprise? }  → 200 LoginView: starts a login, with what to show
 *   GET  /api/providers/:name/login         → 200 LoginView: the latest login's progress; 404 when none was started
 *   POST /api/providers/:name/login/paste   { text }  → 200 LoginView: the Anthropic key, or the address Codex's browser ended on
 *   POST /api/providers/:name/login/open    → 200 LoginView: open the waiting login's address in the browser again
 *   POST /api/providers/:name/login/cancel  → 200 LoginView: stop a waiting login
 *   POST /api/providers/:name/logout        → 200 { provider, removed }
 *
 * `login` is the command line's way in (`qm login <name>`); `method` is
 * `key`, `device-code` or `browser`; `flow` is the latest LoginView or null.
 * A LoginView (`logins.ts`) is `{ provider, method, state, show?, error?,
 * started, ended? }`, with `state` one of waiting, done, failed or cancelled.
 * No answer ever carries a token, a key or the device-flow internals.
 *
 * Models come from `listModels` (`src/model-list.ts`), the same sources as
 * `qm models`. The context limit is the one a session on that model would
 * measure its context share against. With no login the answer is 409
 * `{ error, login }`, `login` being the command to run; the page links it to
 * the Providers screen.
 */

function provider(name: string | undefined): ProviderName {
  if (!name || !isProvider(name)) throw new ApiError(404, `unknown provider "${name}". Known: ${PROVIDERS.join(", ")}`);
  return name;
}

/** A body that may be empty: `{}` then. */
async function optionalBody(request: Request): Promise<Record<string, unknown>> {
  return (await request.clone().text()).trim() ? body(request) : {};
}

export function addProviderRoutes(router: Router, logins: Logins): void {
  router.get("/api/providers", () =>
    json({
      providers: PROVIDERS.map((name) => ({
        name,
        login: `qm login ${name}`,
        method: LOGIN_METHODS[name],
        loggedIn: logins.loggedIn(name),
        ...logins.details(name),
        flow: logins.view(name) ?? null,
      })),
    }),
  );

  router.get("/api/providers/:name/models", async ({ params }) => {
    const name = provider(params.name);
    try {
      return json({ provider: name, models: await listModels(name) });
    } catch (error) {
      // Only an API-key provider fails with GatewayError here: it has no key.
      if (error instanceof GatewayError) throw new ApiError(409, error.message, { login: `qm login ${name}` });
      if (!(error instanceof CopilotError || error instanceof CodexError)) throw error;
      const login = loginCommand(error.message);
      // No login is the developer's to fix; anything else is the provider's answer.
      throw new ApiError(login ? 409 : 502, error.message, login ? { login } : {});
    }
  });

  router.post("/api/providers/:name/login", async ({ params, request }) => {
    const name = provider(params.name);
    const { enterprise } = await optionalBody(request);
    return json(await logins.start(name, { enterprise }));
  });

  router.get("/api/providers/:name/login", ({ params }) => {
    const name = provider(params.name);
    const view = logins.view(name);
    if (!view) throw new ApiError(404, `no ${name} login was started`);
    return json(view);
  });

  router.post("/api/providers/:name/login/paste", async ({ params, request }) => {
    const name = provider(params.name);
    const { text } = await body(request);
    return json(await logins.paste(name, text));
  });

  router.post("/api/providers/:name/login/open", ({ params }) => json(logins.open(provider(params.name))));

  router.post("/api/providers/:name/login/cancel", async ({ params }) => {
    const name = provider(params.name);
    const view = await logins.cancel(name);
    if (!view) throw new ApiError(404, `no ${name} login was started`);
    return json(view);
  });

  router.post("/api/providers/:name/logout", async ({ params }) => {
    const name = provider(params.name);
    return json({ provider: name, removed: await logins.logout(name) });
  });
}
