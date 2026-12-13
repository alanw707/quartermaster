# Critique: the drawer's Usage (context and reprice)

Shots: `shots/{light,dark}-03-drawer-usage.png`. Code: `ui/views/usage.tsx`, `ui/views/reprice.tsx`, `ui/style.css:254–286`. The Reprice page was not shot; its findings here are from the code only, and none are rated.

**Verdict.** The best-designed panel in the app: a headline figure ("Context now: 9.3k of 200k (4.7%)"), a composition bar with a legend in the category tokens, and a per-turn table. Two things undo it. The full-width composition bar sits directly under the thin limit meter and reads as "the context is full", when it shows the make-up of 4.7%. And the same tokens go by three vocabularies across Cost, Usage and Requests ("input / cache-write", "new", "sent"), with numbers that do not visibly reconcile (18,000 + 3,000 = "21k new"; "9.3k sent").

| Rank | Rating | What | Where | Estimated effort |
|---|---|---|---|---|
| 1 | high | The composition bar (`.context-bar.big`, 100% wide, 24px tall, fully coloured) sits under the 4px limit meter and reads as a full context; the real 4.7% is the thin line above it. Label it ("what the 9.3k is made of") and set it apart from the limit meter, or draw the composition inside the limit's scale. | `ui/views/usage.tsx:62–66`, `ui/style.css:274`, `ui/style.css:277` | 45 min |
| 2 | medium | Three names for the tokens of one request: the Cost table's input/output/cached-read/cache-write, Usage's new/cached/out, Requests' sent/cached/out. "new 21k" equals input + cache-write but nothing says so; "sent 9.3k" is a different measure altogether. Pick one vocabulary and say how the figures relate. | `ui/views/usage.tsx:158–164`, `ui/views/session.tsx:76–80`, `ui/views/inspector.tsx` | 2 h |
| 3 | medium | The turn's message is cut to "tidy the notes an…" while the context column (fixed at 26%) holds a short bar and "9.3k · 4.7%" with room to spare. Give the message column the slack. | `ui/style.css:268` (`#context-turns th:nth-child(3)`) | 15 min |
| 4 | medium | A three-line 12px paragraph ("By turn. context: what the turn's last request sent, the bars compared with each other…") explains the columns before the table. Move each to its heading's `title`; keep one line. | `ui/style.css:263` (`.key`), `ui/views/usage.tsx` (the key paragraph) | 30 min |
| 5 | low | The per-turn bar shows a 118-token segment as a 1px sliver between white separators, so its ends read as bracket marks ("[▮▮▮|‖"). Drop segments under a pixel or the separators on them. | `ui/style.css:278` (`.context-bar .seg + .seg`) | 20 min |
| 6 | low | "Largest parts of request 4": nothing says why request 4 (it is the last). "Largest parts of the last request (4)". | `ui/views/usage.tsx:190` | 10 min |
