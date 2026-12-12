# Critique: Settings

Shots: `shots/{light,dark}-15-settings.png` (the General tab only; Prompts, Permissions, Extensions, Skills, MCP, Memory and Network were not shot). Code: `ui/views/settings.tsx`, `ui/views/settings-extensible.tsx`, `ui/style.css:393–450`.

**Verdict.** Settings is truthful (each value's source, the file a change goes to, what is not there yet) and the tabs make it navigable. It still reads as a config-file editor: bold monospace keys are the labels, values are edited as raw JSON with quotes, and every one of twenty-odd rows carries its own value control, its own "in your file" select and its own Set button, at widths that depend on the content, so the Set buttons zigzag down the page.

| Rank | Rating | What | Where | Estimated effort |
|---|---|---|---|---|
| 1 | medium | The Change column's controls take their content's width, so the target selects and Set buttons zigzag (Set at x≈1030 to x≈1160 from row to row). Fix the value and target widths so they line up in columns. | `ui/style.css:406` (`#settings-table td.change`), `ui/views/settings.tsx:228–245` | 30 min |
| 2 | medium | Values are edited as JSON: thinking shows `"medium"` with quotes in a text box while "In effect" says medium; `tools.core` is `["tasks"]`, `tools.lookup` `[]`. A choice from a known set (thinking) should be a select; lists a list editor or at least a hint. | `ui/views/settings.tsx:185`, `ui/views/settings.tsx:202–204` | 1 h |
| 3 | medium | The "in your file" select is repeated on all twenty-odd rows, and each row needs its own Set. One "Write changes to: your file / the project's file" at the top and a single "Save n changes" bar. | `ui/views/settings.tsx:237–245` | 2 h |
| 4 | medium | The setting names are config keys in bold mono (`permissionLevel`, `tools.read`, `search.gitignore`) with no description; the key is the label. Lead with words ("Permission level", "Read files"), key in muted mono under it. | `ui/views/settings.tsx:222–224` | 2 h |
| 5 | medium | The two file-path lines at the top are 14px bold Cascadia Mono, heavier than the page's heading; the paths dominate the screen. Regular weight, muted, `--text-sm`. | `ui/views/settings.tsx:48–55` (`FilePath`), `ui/style.css:445` | 15 min |
| 6 | low | A "default" chip sits on every row of the From column; it is the normal case, so the chips are noise that hides the rows that differ. Show a chip only for "user" and "project". | `ui/views/settings.tsx` (From cell), `ui/style.css:400` | 20 min |
| 7 | low | "Its .quartermaster folder applies over yours." — "yours" is unclear (your user settings). "The project's .quartermaster settings apply over your own." | `ui/views/settings.tsx:113` | 10 min |
