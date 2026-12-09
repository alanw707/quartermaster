# 10: Manual check against a real provider

**What to build:** A person runs Handoffs against a real provider, with the compiled `qm.exe` and the installed app, to close the milestone. It is not automated, since it spends real credits and needs a real context limit. Use Copilot `gpt-4.1`, which costs nothing on the test account, and Codex if it is available.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09

**Status:** done (run by Claude, 2026-12-09; findings and open questions in Comments)

**Covers stories:** none directly; it confirms the milestone as a whole

- [x] A written checklist, added to this ticket: `/handoff` in `qm run`; edit and start on another model; `qm run --from`; a second start refused; the automatic trigger with `handoff.contextShare` set low; auto-continue up to its limit; the same flow in the app; `qm cost --chain`.
- [x] Every request of every session in the run rebuilds and verifies.
- [x] The drafting turn read the old session's prefix from cache (cached-read tokens above zero), as the amended ADR-0002 expects. If it did not, find out why and write it down.
- [x] Each real provider's context-overflow error is recorded, so the fallback in ticket 05 matches the real shape and not only the fakes'.
- [x] Findings are written under a `## Comments` heading in this file, and the spec's Further Notes is updated.

## Checklist

Run with the compiled `qm.exe` (built at 12dd11c) against the user's real Copilot and Codex logins, in a scratch project folder. A temporary `config.json` set the Handoff settings for the trigger checks and was removed afterwards.

- [x] `/handoff` in `qm run` (Copilot `gpt-4.1`): the Handoff drafted, shown, session ended with `handoff`.
- [x] Edit (`$EDITOR` = a script that appends a line) and start on another provider and model (Codex `gpt-6-astra`): the edited text was the new session's first message; `started_from` names the old session.
- [x] `qm run --from` on a Handoff left unstarted: started with the same choices.
- [x] A second start refused, naming the session already started (`qm run --from`, exit 1; `POST …/handoff/start`, 409).
- [x] The automatic trigger with `handoff.contextShare` low (0.4%, then 0.3%): fired between turns, in `qm run` and in `qm serve`; also at the default 80% on `gpt-4o-mini` (12,288-token prompt limit).
- [x] Auto-continue up to its limit (`autoContinueLimit: 2`): "1 of 2", "2 of 2", then stopped with the limit message, the third Handoff waiting; the same in `qm serve` (`handoff_started` ×2, `auto_continue_stopped`).
- [x] The same flow in the app: `qm serve` driven over its API as the window does, and its page in the in-app browser: a waiting Handoff edited and started from the panel, the new session's reply shown live, Hand off from the live view, the panel, Leave.
- [x] `qm cost --chain` and `GET /api/sessions/:id/chain`: three sessions with subtotals; "price unknown (copilot)" kept out of any total.
- [x] The installed app (built and installed per-user from this tree): it starts its own `qm.exe serve`, opens the Quartermaster window, and on close exits 0 with no `qm.exe` left. The page it shows was driven in the in-app browser above.
- [x] A terminal editor as `$EDITOR`: real vim (Git for Windows' build) through `qm run` against Copilot, with keys typed while vim ran (`G`, `o`, a line, Esc, `:wq`); the edited Handoff held the typed line. Driven over pipes, not a console. See "Terminal editors" below: this found a defect, now fixed.
- [x] The installed window clicked through: the installed app was started with WebView2's remote debugging on (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…`) and Playwright attached to the window's own page (`tauri.localhost`). The session list (41 sessions), a waiting Handoff's view with its chain ("session 4 of 4"), the Handoff edited and started from the panel, the new session's reply shown live, Hand off from the live view (header "ended (handoff)"), and Leave. No `qm.exe` was left running; the new session's record ends `session_end` `handoff`.

## Comments

**2026-12-09, run by Claude against real Copilot and Codex.** 19 sessions in all.

- **Requests verify.** All 42 requests of the 19 sessions rebuild from their records and match the hashes of the bytes sent (`qm request`), on Copilot and Codex, from `qm run` and `qm serve`.
- **The drafting turn reads the cache** (ADR-0002's amendment holds). Copilot `gpt-4.1`: 2,560 of about 2,900 tokens cached-read on the drafting turn; Copilot `gpt-4o-mini`: 11,392 cached-read; Codex `gpt-6-astra`: 319,104 cached-read. A prefix under about 1,024 tokens is not cached at all (OpenAI's minimum), so a short session's drafting turn shows 0 and the existing notice says why.
- **Copilot's overflow error:** `400`, "prompt token count of 35041 exceeds the limit of 12288" (`gpt-4o-mini`). It is the shape the fakes send, Pi's `isContextOverflow` recognises it, and the failure line calls it a context-window overflow. **Finding:** Copilot does not enforce its listed max-prompt figure at the line: a drafting request of 12,712 tokens on that 12,288 model was accepted. A drafting turn just past the limit can therefore succeed; the rule-built fallback is reached only well past it.
- **Codex's overflow error, first attempt: not reached.** **Finding:** a 319,255-token prompt was accepted on `gpt-6-astra`, whose listing gives `context_window: 272000`; the same listing also gives `max_context_window: 872000`, which is likely the enforced limit. `qm` measures the context share against `context_window`, so the trigger fires early and the share reads above 100%. That errs safe, but it is an open question (as ADR-0004 decided for Copilot) which figure the share should use. That run spent a large share of the ChatGPT plan's Codex usage.
- **Fixed during the run (with tests):** the live view's header kept saying "running" after the session ended; it now says "ended (reason)". Before the run, two gaps were closed: two processes starting the same Handoff (a claim file, `src/handoff-claim.ts`) and a page opened mid-reply missing the text already streamed (`stream_opened.replying`).
- **Codex's overflow error, second attempt (about 950,000 tokens, past `max_context_window`):** refused before the reply began, with no usage: a 200 stream whose third event is `{"type":"error","error":{"code":"context_length_exceeded","message":"Your input exceeds the context window of this model. …"}}`. Not the `response.failed` event the fake sent. Pi's `isContextOverflow` recognises it, so the Handoff's rule-built fallback worked; but `qm`'s failure line did not, and told the developer to send the message again. **Fixed:** the failure line now gives the context-window advice for an in-stream overflow, and the fake sends the real shape (test: a turn past the limit says so, on all three providers).

### Decisions on the open questions (2026-12-09)

Taken to finish the milestone, each with tests; easy to revisit.

1. **The Handoff printed twice in `qm run`.** The drafting reply is no longer streamed; `/handoff` (and a retry) prints "qm: drafting a Handoff (Ctrl+C stops it)." and the Handoff is printed once, whole. The automatic trigger already says it is drafting. The app still streams the drafting turn, as its panel follows it.
2. **The 80% warning beside the automatic Handoff.** On the turn that fires the trigger the warning ends "A Handoff is drafted next." instead of "Time to wrap up this session."; the drafting turn itself, which ends the session, gets no context warning. The warnings stay in the record.
3. **Policy-disabled Copilot models** are left out of the start choices (`listModels`: the CLI's list, the page's menu, `GET /api/providers/copilot/models`). `qm models` still lists them, marked `disabled`.
4. **Which Codex limit:** `context_window`, as before, now recorded in ADR-0011. `max_context_window` (872,000 for every model) is the backend's hard ceiling.
5. **Copilot's loose max-prompt:** no change. `qm` keeps measuring against the listed max-prompt figure (ADR-0004), so the trigger errs early; a real overflow is still recognised.

### Terminal editors

**Defect found and fixed.** `editText` runs `$EDITOR` with stdin inherited, but `qm`'s `LineReader` read `Bun.stdin.stream()`, which goes on reading ahead once a reader exists: a terminal editor got none of the keys typed while it ran, and `qm` took them as answers to its next prompt. A test editor that reads its edit from stdin (`test/fake-terminal-editor.ts`) showed it: it waited 10 s and gave up, while `[s]tart · [e]dit · [q]uit` was asked again with its line. `LineReader` now reads `process.stdin` only while a caller waits, and pauses as soon as a piece arrives; a caller that gives up (Ctrl+C at a permission prompt) calls its read off, which also closes the edge case of an abandoned read in flight. Test: "a terminal editor gets the keys typed while it runs" in `test/handoff-start.test.ts`; real vim confirmed it afterwards.

- **Earlier list, now decided (see above):**
  - In `qm run` the Handoff is printed twice: as the drafting reply streams, then again under `--- Handoff ---` before the choices.
  - The 80% warning ("Time to wrap up this session") still prints beside the automatic Handoff that the same threshold fires.
  - The start choices (the CLI's model list and the page's model menu) list Copilot models the account's policy disables, which `qm models` marks `disabled`; starting on one would fail at the provider.
