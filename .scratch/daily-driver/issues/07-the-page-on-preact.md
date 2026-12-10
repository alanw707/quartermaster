# 07: The page on Preact, behaviour unchanged

**What to build:** Groundwork. Move the page in `ui/` from hand-built DOM (`el()` in `ui/dom.ts`) to Preact with `@preact/signals`, view by view, keeping every behaviour as it is. One state module holds the open session(s) and their event streams. The `bundle-ui` macro bundles JSX/TSX.

**Blocked by:** None (can start immediately)

**Status:** todo

**Covers stories:** none directly; tickets 08–12 build on it

- [ ] Every existing view is ported:
  - sessions list;
  - session view with the Exchange, Cost, Reprice, Context, Inspector and Handoff panel;
  - new session form;
  - live session;
  - suggestions.
- [ ] The existing Playwright page tests pass **without changes**, except selectors that named internals. Each such change is listed in this ticket's Comments.
- [ ] `bun run typecheck` covers the TSX. `qm.exe` still serves the page with no file beside it.
- [ ] The bundle size is noted before and after in Comments.
