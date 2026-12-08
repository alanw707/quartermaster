# 09: Copilot login, logout and model listing

**What to build:** A developer logs in to Copilot from the command line with a device code, stays logged in between runs, can log out, and can list the models Copilot offers with each one's context limit as Copilot reports it. Copilot is reached through the endpoint route, not the official SDK (ADR-0004).

**Blocked by:** 01

**Status:** done

**Covers stories:** 1, 2, 3, 4

- [x] `qm login` for Copilot shows a device code and the address to enter it at, waits, and confirms success.
- [x] The login is kept in the same local credential store as the API key from ticket 01, and a second run needs no login.
- [x] An expired short-lived Copilot token is renewed without asking the developer.
- [x] `qm logout` removes the stored Copilot credentials from the machine.
- [x] `qm models` lists the models Copilot offers this account, each with the context limit read from Copilot's model listing at runtime.
- [x] The fake provider server speaks the device-flow and model-listing endpoints, and tests cover login, a second run without login, logout and the model list.
- [x] No token appears in any printed output or log.

## Comments

**2026-12-08, done against the fake only.** Nothing here has touched the real GitHub or Copilot services; ticket 13 must check the device flow, the token exchange and the shape of the model listing against the real thing.

Commands:

- `qm login copilot [--enterprise <domain>]`, `qm logout <provider>` (`copilot` or `anthropic`; the provider must be named), `qm models` (same as `qm models copilot`).
- `copilot` is not yet in the gateway's `PROVIDERS`, so `qm run --provider copilot` is still refused. Ticket 10 adds it there.

For ticket 10:

- All Copilot logic is in `src/copilot.ts`. Call `copilotAccess()` before every request, not once per session: it returns `{ token, baseUrl }`, renewing and saving the short-lived token when it is within five minutes of expiry. `copilotAccess({ forceRenew: true })` is for a 401 from Copilot. Send the token as `Authorization: Bearer`, with `COPILOT_HEADERS`.
- `listCopilotModels()` returns each chat model's `contextWindow`, `maxPromptTokens` and `maxOutputTokens` as Copilot reports them (undefined when it reports none). Copilot's `max_prompt_tokens` is often lower than its context window; ticket 10 must decide which one the context share is measured against.
- Credential shape, stored under the key `copilot`: `{ kind: "copilot", githubToken, copilotToken, copilotTokenExpiresAt (ms), apiBaseUrl, enterpriseDomain? }`. `apiKeyFor` in the gateway returns undefined for it on purpose.
- Addresses and their overrides: `QM_GITHUB_BASE_URL` (default `https://github.com`, device flow), `QM_GITHUB_API_BASE_URL` (default `https://api.github.com`, token exchange), `QM_COPILOT_BASE_URL` (default: the `endpoints.api` address from the token exchange, else the token's `proxy-ep`). `test/fake-copilot.ts` serves all three and exposes them as `fake.env`; it does not yet speak the chat wire format.

Choices worth knowing:

- Pi's device-flow helpers are not used, because they fix the GitHub addresses and tests could not redirect them. The endpoints, client id and editor headers are the same ones Pi uses (the VS Code Copilot Chat client), which is the "not blessed for arbitrary clients" point ADR-0004 says must be stated in the documentation.
- Unlike Pi, login does not switch on every model's policy for the account (`POST /models/<id>/policy`). If the real service refuses a model until its policy is accepted, that belongs to ticket 10 or 13.
- The model list shows entries of type `chat` that Copilot does not mark `model_picker_enabled: false`.
- Error messages carry the HTTP status and the server's short reason field only, never a response body, so a token cannot leak through one.
