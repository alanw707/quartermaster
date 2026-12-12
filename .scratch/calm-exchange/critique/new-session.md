# Critique: the new-session form

Shots: `shots/{light,dark}-07-new-session.png`. Code: `ui/views/new-session.tsx`, `ui/components/start-fields.tsx`, `ui/style.css:80, 157–161, 600–612`.

**Verdict.** Short and clear, with labels in one column and the primary Start where the eye ends. But in the state it opens in it looks half-built: the Model control is an empty 38px box with only a caret, the intro sentence talks about a thinking level and context window that are not on screen yet, and Start is primary-blue while nothing is chosen. The Recent folder sits a few pixels off the column of controls it belongs to.

| Rank | Rating | What | Where | Estimated effort |
|---|---|---|---|---|
| 1 | medium | Model is an empty select, 38px wide with a caret, until a provider is chosen; it looks broken. Disable it with "choose a provider first", at the same width as Provider. | `ui/components/start-fields.tsx:32` | 20 min |
| 2 | medium | Start is enabled and primary with no provider and no folder chosen. Disable it until both are set, with the reason beside it, or say what is missing when pressed. | `ui/views/new-session.tsx:33` | 30 min |
| 3 | medium | "Recent:" and its folder start at x≈433 while the inputs start at x≈441: `.folder-choices` is offset by 8rem but the labels are 8rem plus their padding, so the list sits outside the controls' column. | `ui/style.css:157` (`.folder-choices`), `ui/style.css:80` | 15 min |
| 4 | medium | The project folder can only be typed or pasted; there is no Browse… for a native folder picker. | `ui/components/start-fields.tsx:165–190` | 2 h |
| 5 | low | The intro says the model, thinking level and context window chosen here can be switched later, but thinking and context are not shown until a provider is picked. "The model and its settings can be switched later, from the composer." | `ui/views/new-session.tsx` (intro paragraph) | 10 min |
| 6 | low | Controls have three right edges (Provider 150px, folder 420px, Permissions 395px). One width for the selects and the folder input would make a cleaner column. | `ui/components/start-fields.tsx`, `ui/style.css:77` | 15 min |
| 7 | low | The permission options lead with the enum ("ask: before every write, edit and command"). Lead with the words ("Ask before every write, edit and command"). | `ui/components/start-fields.tsx` (permission options) | 10 min |
