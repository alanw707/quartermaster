# 01: The Output Store and the preview seam

**What to build:** spec sections 1 and 2.

- `src/context/output-store.ts`: the `OutputStore` interface and `FileOutputStore` (`<sessionsDir>/<id>.outputs/<sha256>.txt`, written once).
- `src/context/preview.ts`: the `PreviewRule` type and the rule `cap`, which is `capResult` moved unchanged.
- The runner's `afterToolCall`: extensions, then store the full text, then the first rule that answers. Record `details.shown = { rule, reason, sha256, chars }` on every text result. Record `session_start.previewRules`.
- Deleting a session deletes its outputs folder.

**Blocked by:** none

**Status:** done

- [x] Every existing test passes unchanged.
- [x] A shell result over the cap: its full text is in the store under the recorded SHA-256, and the model got exactly what `capResult` gave before.
- [x] `details` is not sent on any wire: no Pi provider reads a tool result's `details`, and every request in the suite still verifies.
- [x] Deleting a session removes `<id>.outputs/`.
