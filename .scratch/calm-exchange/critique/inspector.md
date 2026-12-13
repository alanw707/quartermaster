# Critique: the drawer's Inspector (and the drawer's chrome)

Shots: `shots/{light,dark}-04-drawer-inspector.png`, the tab row in 03–06. Code: `ui/components/drawer.tsx`, `ui/components/tabs.tsx`, `ui/views/inspector.tsx`, `ui/state/drawer.ts`, `ui/style.css:93–98, 143–155, 289–301`.

**Verdict.** The requests table is dense in the right way (one row per request, tabular figures, the tool's action in words) and fits the 40% drawer without overflow. The trouble is around it. The "Details" toggle sits in the drawer's tab row with the same underline as a selected tab, so two tabs look selected at once; the tab is called Inspector but its content is headed Requests; the "sent" bars are 1–2px slivers; and the drawer's tabs take no arrow keys and have no close button. The single-request view was not shot.

| Rank | Rating | What | Where | Estimated effort |
|---|---|---|---|---|
| 1 | high | The "Details" toggle, when open, gets the selected tab's accent underline and sits flush against the drawer's tabs, so it reads as a fifth tab: in every drawer shot two "tabs" are underlined at once ("Details" and "Inspector"). Give it the look of a toggle (a panel icon or "Hide details", no underline) and keep it out of the tab row's rhythm. | `ui/style.css:155` (`#drawer-toggle[aria-expanded="true"]`), `ui/components/tabs.tsx:22–32` | 30 min |
| 2 | medium | The tab is "Inspector" but the panel's heading is "Requests", as is the same table on the past-session page: one thing, two names. Name the tab "Requests". | `ui/state/drawer.ts:11`, `ui/views/inspector.tsx:94` | 15 min |
| 3 | medium | The "sent" bars (`.meter`, 2.5rem) show the share of a 200k limit: at 4.7% that is a 1–2px tick, so all four rows look empty. Scale against the largest request in the turn, or give the fill a minimum visible width and show the percentage in the `title`. | `ui/style.css:299–300` | 20 min |
| 4 | medium | The request number is the only link into a request: a single underlined digit, about 8×18px. Make the whole row (or "Read notes.txt") the target. | `ui/views/inspector.tsx` (`RequestsSection`), `ui/style.css:295` | 30 min |
| 5 | medium | A three-line, 12px muted paragraph glossary ("In tokens, as the provider reported them. sent: … cached: … out: …") precedes every requests table, on the page and in the drawer. Move each definition to its column heading's `title`, keep one short line. | `ui/views/inspector.tsx` (`RequestsSection` intro) | 30 min |
| 6 | medium | The drawer's tablist has no roving tabindex or arrow keys, and the drawer has no close control of its own: closing it means finding "Details" in the far corner of the tab bar. | `ui/components/drawer.tsx:30–35` | 1 h |
| 7 | low | With no session open the drawer says "Open a session to see its cost, context, requests and Handoff here." — it names neither the Usage tab by its name nor Proposals, which does work without a session. | `ui/components/drawer.tsx:41` | 10 min |
