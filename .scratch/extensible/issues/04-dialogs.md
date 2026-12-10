# 04: Dialogs

**What to build:**

- `ui.confirm(title, message?)`, `ui.select(title, options)`, `ui.input(title, placeholder?)` and `ui.notify(message, level?)` on the extension API. All but `notify` return a promise of the answer, or `undefined`.
- **`qm serve`:** a `dialog_asked { dialogId, by, kind, title, ... }` stream event, `POST /api/sessions/:id/dialogs/:dialogId { answer }`, and `dialog_answered`. A dialog still open when the session ends answers `undefined`.
- **The app:** a modal in the conversation pane, like the permission prompt; `notify` is a toast.
- **`qm run`:** asks on the terminal (`y/n`, a numbered list, a line).
- **Recorded:** each answered or ended dialog is a `dialog { by, kind, title, options?, answer }` event, and `notify` is a `dialog` with no answer. The Exchange shows them.

**Blocked by:** 01

**Status:** not started

**Covers stories:** 12

- [ ] A fixture command asks each kind, over HTTP and over `qm run`, and the answers are recorded.
- [ ] A dialog open at session end resolves to `undefined`.
- [ ] Playwright: the modal answers, and the toast shows.

## Comments
