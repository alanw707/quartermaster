# 13: Manual check against real providers, and the installed app

**What to build:** Nothing new, unless the check finds defects, which are fixed here or in follow-up tickets. Run milestone four end to end against real Copilot and Codex in the **installed** app. Click it through by attaching Playwright to the window's WebView2 (`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…`, as in milestone three's ticket 10).

**Blocked by:** 01–12

**Status:** todo

**Covers stories:** 24, 47

- [ ] Log in to Copilot and Codex from the Providers screen, then log out and back in. The network log shows the calls with secrets masked.
- [ ] A real project with `AGENTS.md` and a project `.quartermaster/` (one config value, one prompt override, one rule):
  - the session's first request shows them, with their sources in the Inspector;
  - the header shows that project files applied.
- [ ] The model explores with `grep`/`find`/`ls` without a single prompt. An "always allow" rule made mid-session stops the next prompt. A yolo session runs unasked and says so.
- [ ] Two sessions in two tabs, live status in the sidebar, and markdown, cards and diffs throughout.
- [ ] A session ended, the app closed and reopened, then the session continued. The continued request reads from the provider's cache, and every request of the session verifies.
- [ ] A Settings change and a prompt override checked in the Prompts tab, then a new session using them.
- [ ] Findings, and any defects with their fixes, recorded in this ticket's Comments.
