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

**Status** — Partial. The isolated npm installation passed the local WebView2 walkthrough. Live Copilot and Codex checks with the full scenario and their record rebuilds remain open.

**Covers stories:** 52, and the milestone as a whole

## Comments

2026-12-12 · On 9223807 the extracted app passed sign-in, permissions, restart, restore and sign-out for local Anthropic, Copilot and Codex servers. Each session passed offline reconstruction. The check found no fixture secrets in the captured UI, JSON responses or sessions. See `scripts/check-desktop-providers.ts`. The live integration walkthrough is still open.

2026-12-12 · The extracted 59f9609 desktop passed the extension command, tool, dialog, skill, lazy stdio MCP, approval, steering and follow-up checks in `scripts/check-desktop-extensible.ts`. A held queue response preserved a second draft and the record rebuilt. The provider was scripted locally. This check stopped before Handoff and recall.

2026-12-12 · The extracted 59f9609 desktop passed `scripts/check-desktop-chain.ts` using a local provider. A session recalled, searched and read memory, then continued automatically at 72,000 tokens (40% of the cap) with only the two unfinished tasks. A retrospective proposal was previewed and explicitly accepted in the drawer. A new session recalled and read the approved memory after restart. All three records rebuilt. The installed app and live Copilot and Codex walkthroughs remained open at that point.

2026-12-12 · Both npm launchers ran from a separate local prefix on 9169d4a. Each installed executable matched the reviewed portable file. WebView2 passed all three simulated providers, extension command and dialogs, skill expansion and direct retrieval, lazy stdio MCP and denied and approved writes. Delayed acknowledgement preserved the draft. Steering and follow-up arrived once each. The installed app also passed the 40% Handoff, unfinished tasks, draft retention, retrospective approval, recall after restart, three-file rename and record rebuild checks. Windows UI Automation inspected 13 views. These were local scenarios with isolated homes. The live check still needs the real accounts and a real filesystem or GitHub MCP server.
