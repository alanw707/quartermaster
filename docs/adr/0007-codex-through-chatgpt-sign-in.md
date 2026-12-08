# Codex through ChatGPT sign-in, as the Codex command line

Quartermaster reaches OpenAI's Codex models by signing in with a ChatGPT account, the way Pi and the Codex command line do: a browser login with PKCE and a callback on `localhost:1455`, then calls to `chatgpt.com/backend-api` with the access token and the account id. It uses the Codex command line's own OAuth client id, as it uses VS Code's for Copilot (ADR-0004). An OpenAI API key was the alternative. It is fully sanctioned, but it bills per token, and the point is to use the plan the developer already pays for.

OpenAI runs an official "Sign in with ChatGPT" programme for third-party developer tools, with named partners such as OpenCode, and usage counts against the plan. Quartermaster is not a registered partner, so this falls under ADR-0005's rule ("only where the provider runs a programme that permits them") in spirit, not to the letter.

## Consequences

The documentation must say plainly that qm presents itself as the Codex command line and is not an approved partner, before any public release. OpenAI can withdraw this at any time, by changing the client id's rules or the backend's checks. If it does, the fallback is an OpenAI API-key provider. Usage under a ChatGPT plan is not billed per token, so its cost is shown as notional cost (GLOSSARY), never added to real cost. Pi's Codex provider sends over a WebSocket by default and retries on its own; qm forces plain HTTP so every request passes the recording wrapper, and lets Pi's retries stand in place of its own for this provider.
