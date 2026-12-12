# 01: The Output Store and the preview seam

**What to build:** spec sections 1 and 2.

- `src/context/output-store.ts`: the `OutputStore` interface and `FileOutputStore` (`<sessionsDir>/<id>.outputs/<sha256>.txt`, written once).
- `src/context/preview.ts`: the `PreviewRule` type and the rule `cap`, which is `capResult` moved unchanged.
- The runner's `afterToolCall`: extensions, then store the full text, then the first rule that answers. Record `details.shown = { rule, reason, sha256, chars }` on every text result. Record `session_start.previewRules`.
- Deleting a session deletes its outputs folder.

**Blocked by:** none

**Status:** ready-for-agent

- [ ] Every existing test passes unchanged.
- [ ] A shell result over the cap: its full text is in the store under the recorded SHA-256, and the model got exactly what `capResult` gave before.
- [ ] `details` is not sent on any wire (Anthropic, chat-completions, responses); if one sends it, `shown` moves to its own event.
- [ ] Deleting a session removes `<id>.outputs/`.
