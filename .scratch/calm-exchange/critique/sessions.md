# Critique: the sessions list (home)

Shots: `shots/{light,dark}-01-sessions.png`. Code: `ui/views/sessions.tsx`, `ui/style.css:163–170`.

**Verdict.** An honest ledger, and the cost column's tabular figures read well, but at the reference size the table does not fit: the folder column is cut at the right edge in both themes, so the one column that says where a session ran is the one you cannot read. The rest is repetition: the provider and currency are repeated in every cost cell, the model is the same on every row, and the only name a session has is its ID.

| Rank | Rating | What | Where | Estimated effort |
|---|---|---|---|---|
| 1 | high | The folder column runs off the right edge at 1440×900 in light and dark: "C:\Users\alanw\Ap / ata\Local\Temp\qr…" is clipped and the view scrolls sideways. Shorten the folder from the left (`shortFolder`, as the live head does) with the full path in a `title`. | `ui/views/sessions.tsx:27`, `ui/style.css:164`, `ui/style.css:169` (`#sessions td:last-child`) | 30 min |
| 2 | medium | Every cost cell and the total repeat "(anthropic, USD)", adding about 110px per row to a table that already overflows. Put the unit in the column heading when all rows share it. | `ui/views/sessions.tsx:25` (`costText`) | 30 min |
| 3 | medium | The same session is "running" in the table and "idle" in the sidebar (dark-01, 20261212-014518-d7318e): the table shows the record's status, the sidebar the live one. Use the live status words here too. | `ui/views/sessions.tsx:26` (`statusText`) | 45 min |
| 4 | medium | Rows are told apart only by an opaque ID link; model and provider are identical on every row. Once sessions have titles (sidebar #1), show the title as the link text and the ID in its `title`. | `ui/views/sessions.tsx:19` | 1 h |
| 5 | low | The total is a one-item bulleted list ("• total: $0.087510 … over 4 sessions"); a lone bullet reads like a stray. A plain line or a table footer row. | `ui/views/sessions.tsx:33–37` (`.totals`) | 10 min |
| 6 | low | The tab bar's "Details" toggle is shown on pages with no session (sessions, new session, settings, providers, suggestions); pressing it opens an empty drawer that says "Open a session to see…". Hide it when there is no current session. | `ui/components/tabs.tsx:22–32`, `ui/components/drawer.tsx:41` | 20 min |
