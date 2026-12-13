# Critique: the drawer's Handoff and Proposals tabs

Shots: `shots/dark-05-drawer-handoff.png`, `shots/light-06-drawer-proposals.png` (and their pairs). Code: `ui/components/drawer.tsx:86–95`, `ui/components/handoff.tsx`, `ui/components/proposals.tsx`. Only the empty states were shot; a ready Handoff and a list of proposals were not.

**Verdict.** Both tabs were seen empty, and both empty states are sentences with no way forward. Handoff says "No Handoff in this session yet." and offers nothing, not even where Hand off lives. Proposals explains itself better but drops "/retro" in as if it were known. The four drawer panels do not share a layout: Usage and Handoff start with no heading, Inspector has "Requests", Proposals has a Title Case "Improvement Proposals", and their first lines sit at different heights.

| Rank | Rating | What | Where | Estimated effort |
|---|---|---|---|---|
| 1 | medium | The Handoff empty state is a dead end: "No Handoff in this session yet." with no button, and no hint that Hand off is in the live session's head (or that an ended session cannot make one). Add "Hand off now" for a live idle session, a sentence otherwise. | `ui/components/drawer.tsx:93` | 30 min |
| 2 | medium | The panels do not share a head: Usage and Handoff have none, Inspector says "Requests", Proposals "Improvement Proposals" (Title Case, unlike every other heading); the first line starts at y≈59, 73 or 83 depending on the tab. One heading style and top margin for all four. | `ui/components/proposals.tsx:62`, `ui/views/inspector.tsx:94`, `ui/components/drawer.tsx:93`, `ui/style.css:97` | 20 min |
| 3 | low | "…or on /retro." does not say /retro is something you type in the composer. "…or when you type /retro in a session." | `ui/components/proposals.tsx:64` | 10 min |
| 4 | low | Proposals is the one tab that is not about the current session (it lists every ended session's proposals), and nothing on it says so. A short "From all sessions" under its heading. | `ui/components/proposals.tsx:61–64` | 10 min |
