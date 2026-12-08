# Quartermaster

A coding-agent harness for the command line: `qm`.

## Build and install

Building needs [Bun](https://bun.sh) 1.4 or later and git. Running the result needs neither.

```
bun install
bun run build
```

This writes one file, `dist/qm.exe` (about 115 MB; it carries the Bun runtime). `qm --version` prints the version and the commit it was built from; a build from a working tree with uncommitted changes is marked `-dirty`.

To install, copy `qm.exe` to any folder on the target Windows machine and add that folder to `PATH`. There is nothing else to install. Credentials and session records are kept under `%USERPROFILE%\.quartermaster` (set `QM_HOME` to move them).

## Providers and login

`qm run --provider <name> --model <id>` starts a session in the current folder. There are three providers. `qm help` lists every command.

| Provider | Log in | Models | Cost shown as |
| --- | --- | --- | --- |
| `anthropic` (the Anthropic API) | `qm login anthropic`, then paste an API key | any Anthropic model id | US dollars, billed per token |
| `copilot` (GitHub Copilot) | `qm login copilot [--enterprise <domain>]`: enter the printed code at the printed GitHub address | `qm models` (or `qm models copilot`), read from Copilot's own listing | AI Credits and the same cost in dollars, billed per token |
| `codex` (OpenAI's Codex models, through your ChatGPT plan) | `qm login codex`: sign in with ChatGPT in the browser | `qm models codex`, read from the Codex backend's own listing for your account (it also sets each model's context limit) | notional dollars, labelled `notional` |

`qm logout <provider>` removes the stored login. Logins are kept in `credentials.json` under the Quartermaster home folder, never in a session record.

**Copilot** is reached through its endpoint with the client id and editor headers of VS Code's Copilot Chat, as other third-party tools do (ADR-0004). GitHub has not approved Quartermaster for this.

**Codex.** `qm login codex` prints a sign-in address and opens it in your browser. After you sign in, the browser comes back to `http://localhost:1455/auth/callback`, which qm listens on, and the login is stored. If the browser cannot reach that address (qm runs on another machine, or port 1455 is taken), copy the address the browser ended on, or just its code, paste it at the prompt and press Enter. The access token is renewed with the stored refresh token when it nears expiry. Every request goes over plain HTTP, so it is recorded and can be reprinted and verified like any other. Usage under a ChatGPT plan is not billed per token, so each turn's cost is a notional figure from OpenAI's per-token prices (`prices/codex.json`), shown as `$0.005575 (codex, USD, notional)` and never added to real cost in the session line, `qm sessions` or `qm cost`.

> **Caveat (ADR-0007).** qm signs in to ChatGPT as the Codex command line does, with the Codex command line's own OAuth client id, and calls the same backend it uses. OpenAI runs a "Sign in with ChatGPT" programme for third-party tools, but Quartermaster is not an approved partner. OpenAI can stop this at any time, by changing the client id's rules or the backend's checks. If it does, the fallback is an OpenAI API key, billed per token.

For tests, every provider address can be redirected: `QM_ANTHROPIC_BASE_URL`; `QM_GITHUB_BASE_URL`, `QM_GITHUB_API_BASE_URL`, `QM_COPILOT_BASE_URL`; `QM_OPENAI_AUTH_BASE_URL`, `QM_CODEX_BASE_URL` and `QM_CODEX_CALLBACK_PORT` (0 picks a free port). `QM_NO_BROWSER` stops `qm login codex` from opening a browser.

## Tests

To run the test suite against the executable instead of the source:

```
bun run test:exe
```

This rebuilds and then runs `bun test` with `QM_CLI` pointing at `dist/qm.exe`. Set `QM_CLI` yourself to test any other copy.
