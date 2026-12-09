# 11: Manual check of the app against a real provider

**What to build:** A short manual run of the installed app against a real provider, to close the milestone: a session with a tool call and a permission prompt, the inspector on its requests, its context usage report, a repricing, and the suggestions page.

**Blocked by:** 05, 06, 07, 08, 09, 10

**Status:** done (run by Claude with the user's approval, 2026-12-09; two findings go to ticket 12)

**Covers stories:** none directly; it confirms the milestone as a whole

- [x] A session on Copilot or Codex from the app, with a write allowed and a command denied, and an interrupt.
- [x] Two sessions at once, both records verifying (`qm request` on each).
- [x] The inspector on the second turn's request shows a cached prefix where the provider reports cached tokens.
- [x] The context usage report and a repricing for that session read sensibly.
- [x] Closing the app ends the sessions as `app_closed` and leaves no `qm` process.
- [x] Findings written under `## Comments` here.

## Comments

**2026-12-09, run against real Copilot with the user's approval.** The app was installed with its NSIS installer (`/S`, per-user, into `%LOCALAPPDATA%\Quartermaster`). The checks drove the installed `qm.exe serve` over its API, as the window does, with the user's real Copilot login and a scratch project folder; the window itself was then started and closed from the installed `quartermaster.exe`. The window was not clicked through by hand. Model: `gpt-4.1` (chat completions wire).

- **Write allowed, command denied, interrupt.** The write prompt read `Permission needed to write hello.txt (2 characters): | hi`; allowed, the file held `hi`. The shell prompt for `echo quartermaster` was denied and the model said the command was not run. An interrupt returned `interrupted` and the turn recorded `none (no response)` (it came before any reply text). All five requests of that session verified in the inspector.
- **Two sessions at once.** Two `gpt-4.1` sessions ran both turns at the same time. Each record's requests all verify with `qm request` (2/2 each), neither record holds the other's prompt, and neither holds the core's token.
- **Cache and the inspector.** With a prompt of about 2,900 tokens, turn 2 of both sessions read 2,816 tokens from cache. The inspector reports `cachedReadTokens: 2816` and marks the system prompt and tool definitions as cached. **Finding 1:** the next part, a 2,511-token user message, is shown as not cached, though the provider cached most of it: OpenAI caches in 128-token blocks, so the prefix ended inside that part. The view should say the cache ends partway through a part, with how much of it.
- **Context report and repricing** read sensibly: categories sum to each turn's reported total (2,903 and 2,923), and repricing to `claude-3-5-haiku-20241022` gives `$0.002334` for turn 1 with the notice. `gpt-4.1` still has no Copilot price (known since milestone one).
- **Closing.** Closing the core's stdin ended both running sessions with `session_end` reason `app_closed` and exited 0. The installed window started its own `qm.exe` and, on close, exited 0 with no `qm.exe` left.
- **Suggestions** answered over the 20 most recent sessions, with one suggestion (tool results filling context) carrying its figures.
- **Finding 2:** the session summary inside the context report and repricing responses says `status: "interrupted"` for a session this core is still running; the session list correctly says `running`. Those views build the summary from the record alone.
- **Not a phase-2 defect, recorded for milestone one's open fact:** `claude-haiku-4.5`, listed as enabled, was sent on the Anthropic-messages wire (`/v1/messages`, chosen from the listing as ticket 15 intends) and Copilot answered `400 invalid_request_error: The requested model is not supported`. That wire on Copilot is still unconfirmed on this account.
