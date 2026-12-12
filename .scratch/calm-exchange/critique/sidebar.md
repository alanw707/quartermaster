# Critique: the sidebar

Shots: `shots/{light,dark}-01…17` (the sidebar is in every one). Code: `ui/components/sidebar.tsx`, `ui/state/session-list.ts`, `ui/style.css:103–140`.

**Verdict.** The sidebar is calm and the status dots (filled, ring, amber, pulsing green) do their job in both themes; the footer nav and the full-width New session button sit where you expect them. What hurts is identity: every row reads "claude-sonnet-4-5", so five sessions are five identical lines told apart only by a dot and a tooltip, and the row's time is local while every other view of the same session says UTC, so one session carries two different dates. Raw reason codes ("ended (user_exit)") still leak into the second line.

| Rank | Rating | What | Where | Estimated effort |
|---|---|---|---|---|
| 1 | high | Every row's title is the model id ("claude-sonnet-4-5" ×5 in dark-08); sessions cannot be told apart without hovering for the tooltip. Title rows from the first message (about 40 characters), model and time on the second line. | `ui/components/sidebar.tsx:134` (`.model`) | 2 h |
| 2 | high | The row's time is local ("2026-12-11 17:45") while the sessions table ("started (UTC) 2026-12-12 01:45"), the past session's facts and the row's own tooltip say UTC: the same session shows two dates eight hours and one day apart. Use one zone everywhere (local), and say so once. | `ui/components/sidebar.tsx:137` (`shortTime`), `ui/views/sessions.tsx:32`, `ui/views/session.tsx:46` | 45 min |
| 3 | medium | Status line shows raw reason codes: "ended (user_exit)", "ended (handoff)". Say "ended", "handed off", "interrupted". | `ui/state/session-list.ts:139` (`statusWords`) | 20 min |
| 4 | medium | Delete is invisible until hover, then shows as 12px muted text with 0.125rem padding: an 18px-tall target with no button shape, sitting in the selected row (dark-02, "Delete" at the row's bottom right). | `ui/style.css:121`, `ui/style.css:123` (`.item-foot button`, `.delete-session`) | 20 min |
| 5 | medium | Open sessions and ended ones are mixed in one time-ordered list; a live, idle session differs from an ended one only by a filled dot versus a ring at 8px. With twenty sessions the open ones scroll away. Pin an "Open" group first. | `ui/components/sidebar.tsx:47–110` | 2 h |
| 6 | low | The folder group's summary shows only the last segment ("▾ work"); two projects with the same leaf name would read the same. Show a parent segment when two leaves collide. | `ui/components/sidebar.tsx:80` | 30 min |
| 7 | low | In dark, New session is a pale periwinkle (#8ea2ff) slab with dark text: the brightest thing on every screen, even mid-session when it is not the next action. A quieter outline style in dark would keep it findable without shouting. | `ui/style.css:73`, `ui/style.css:109` (`a.new-session`) | 30 min |
