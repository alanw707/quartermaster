# 12: Manual check against real providers, installed app clicked through

**What to build:** nothing new. A check of the milestone in real use.

- **Real Copilot and Codex sessions** with:
  - a real extension written for the check (a tool, a command, a dialog);
  - a real skill run as `/name args`, and one the model loads itself;
  - a real MCP server (filesystem or GitHub) reached through the lookup, started lazily;
  - steering and a follow-up during a long turn;
  - the task list across a Handoff;
  - a Session Chain at 40% with auto-continue;
  - memory recall, `memory_search`, and a retrospective whose proposals are accepted.
- **Records.** Every record from the check passes the hash check and the per-message rebuild check.
- **The installed app.** Clicked through with Playwright attached to WebView2, as before: every new tab, chip, dialog and panel.
- **Findings** are written in this ticket's Comments, with fixes or follow-up tickets.

**Blocked by:** all

**Status** — Partial. The isolated npm installation passed the local WebView2 walkthrough. The global installation passed the real filesystem server check with scripted model responses. Live Copilot and Codex checks with the full scenario and their record rebuilds remain open.

**Covers stories:** 52, and the milestone as a whole

## Comments

2026-12-12 · On 9223807 the extracted app passed sign-in, permissions, restart, restore and sign-out for local Anthropic, Copilot and Codex servers. Each session passed offline reconstruction. The check found no fixture secrets in the captured UI, JSON responses or sessions. See `scripts/check-desktop-providers.ts`. The live integration walkthrough is still open.

2026-12-12 · The extracted 59f9609 desktop passed the extension command, tool, dialog, skill, lazy stdio MCP, approval, steering and follow-up checks in `scripts/check-desktop-extensible.ts`. A held queue response preserved a second draft and the record rebuilt. The provider was scripted locally. This check stopped before Handoff and recall.

2026-12-12 · The extracted 59f9609 desktop passed `scripts/check-desktop-chain.ts` using a local provider. A session recalled, searched and read memory, then continued automatically at 72,000 tokens (40% of the cap) with only the two unfinished tasks. A retrospective proposal was previewed and explicitly accepted in the drawer. A new session recalled and read the approved memory after restart. All three records rebuilt. The installed app and live Copilot and Codex walkthroughs remained open at that point.

2026-12-12 · Both npm launchers ran from a separate local prefix on 9169d4a. Each installed executable matched the reviewed portable file. WebView2 passed all three simulated providers, extension command and dialogs, skill expansion and direct retrieval, lazy stdio MCP and denied and approved writes. Delayed acknowledgement preserved the draft. Steering and follow-up arrived once each. The installed app also passed the 40% Handoff, unfinished tasks, draft retention, retrospective approval, recall after restart, three-file rename and record rebuild checks. Windows UI Automation inspected 13 views. These were local scenarios with isolated homes. The live check still needs the real accounts and a real filesystem or GitHub MCP server.

2026-12-12 · The global e98e0a3 app passed `scripts/check-desktop-filesystem.ts` with the official filesystem MCP server 2.4.3 and a local scripted provider. The skill argument reached the model request. A cold lookup launched the server, the read returned the original contents, a denied write left the file unchanged and the allowed replacement persisted. A second session used the cached definition without starting the server until the first read. Both server processes exited after End session. Both session records passed the hash and per-message rebuild checks. This covers the server component. It leaves the combined live Codex and Copilot walkthroughs open.

2026-12-12 · The installed 7056e37 app passed [all nine local scenarios](../../evaluation.md#installed-desktop-provider-checks--7056e37). The Codex record reader needed to account for the Responses item ID in the scripted fixture. All three provider fixtures now cover extension interactions, both skill invocation paths, the real filesystem MCP server, steering, follow-up delivery, 40% Handoff, memory and record reconstruction. The account and model responses remain simulated.
