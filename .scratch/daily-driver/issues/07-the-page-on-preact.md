# 07: The page on Preact, behaviour unchanged

**What to build:** Groundwork. Move the page in `ui/` from hand-built DOM (`el()` in `ui/dom.ts`) to Preact with `@preact/signals`, view by view, keeping every behaviour as it is. One state module holds the open session(s) and their event streams. The `bundle-ui` macro bundles JSX/TSX.

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** none directly; tickets 08–12 build on it

- [x] Every existing view is ported:
  - sessions list;
  - session view with the Exchange, Cost, Reprice, Context, Inspector and Handoff panel;
  - new session form;
  - live session;
  - suggestions.
- [x] The existing Playwright page tests pass **without changes**, except selectors that named internals. Each such change is listed in this ticket's Comments.
- [x] `bun run typecheck` covers the TSX. `qm.exe` still serves the page with no file beside it.
- [x] The bundle size is noted before and after in Comments.

## Comments

**2026-12-09, done.** `test/ui.test.ts` is unchanged: all 13 page tests pass from source and against a `qm.exe` built by `bun run build` and copied alone into an empty folder (`QM_CLI=<that folder>/qm.exe bun test test/ui.test.ts`). **No selector changed.** Every id, class, label, role and text the tests use is rendered as before. `bun run typecheck` checks `ui/**/*.tsx`: `ui/tsconfig.json` sets `"jsx": "react-jsx"` and `"jsxImportSource": "preact"`. Bun's bundler reads the same file, so `bundle-ui.ts` only changed its entry, to `ui/main.tsx`.

### Bundle size (`app.js`, minified)

| | bytes | gzipped |
|---|---|---|
| before (hand-built DOM) | 22,289 | 7,878 |
| after (Preact + signals) | 56,485 | 17,849 |

Of the after figure, about 22 KB is the libraries: `preact` 11.2 KB, `@preact/signals-core` 4.8 KB, `@preact/signals` 3.2 KB, `preact/hooks` 2.5 KB and the JSX runtime 0.3 KB. The rest is the page's own code. JSX compiles a little larger than the `el()` calls did. The bytes are inlined into `qm.exe` and served from memory, so the size costs nothing at run time worth measuring.

Dependencies are `preact` 11.3.0 and `@preact/signals` 2.11.4, pinned exactly like the Pi packages. They are in `dependencies`, since they ship in the page.

### Layout for tickets 08–12

```
ui/
  main.tsx            entry: the token, the header's links (still in index.html), render(<App/>)
  app.tsx             one component per route; keyed by the navigation, so every go() mounts afresh
  api.ts              unchanged: api(), post(), apiText(), stream()
  format.ts           count, percent, when, messageOf
  state/              signals and the actions on them, no JSX
    route.ts          route signal, go(route), fail(error), openSessionView(id, status)
    sessions.ts       THE state module: LiveSession, openSessions, openSession(id), closeSession(s)
    handoff.ts        NO_HANDOFF, readyHandoff(handoff), startFromHandoff(ready)
    start-settings.ts StartForm (provider/model/folder/permission signals), startForm(problem, defaults?)
  components/         pieces several views share
    common.tsx        Link, SessionLink, Table, Field, ProblemLine, Notes, useLoad
    exchange.tsx      ExchangeItem (one recorded exchange item)
    handoff.tsx       HandoffPanel, HandoffStarted, DraftingChoices
    start-fields.tsx  StartFields (the four start fields over a StartForm)
  views/              one per route; each loads its own data with useLoad
    sessions.tsx  session.tsx  live.tsx  new-session.tsx
    reprice.tsx  context.tsx  inspector.tsx  suggestions.tsx
```

How the pieces fit:

- **`state/sessions.ts` is the one state module for open sessions and their streams.** `openSession(id)` returns the session already open with that id. Otherwise it fetches the record, creates a `LiveSession` and, while this core runs the session, follows its event stream until `closeSession`. `openSessions` is a signal of every open session by id; ticket 08's tabs are a view of it.
- **A `LiveSession` holds signals:**
  - `entries`: the log, as `LiveEntry` items: `exchange`, `reply` (its own text signal, so a streaming reply re-renders one `<pre>`), `tool`, `line`, `prompt` (a `waiting` signal), `choices`;
  - `busy`, `ended`, `handoff` (a `ReadyHandoff` once drafted), `continuedIn` (auto-continue's next session), `draft` (the composer's text, kept per session for tabs) and `problem`.
- **Its actions** are `send`, `answer`, `interrupt`, `handOff`, `end` and `chooseDrafting`. `apply(event)` is the only place stream events are interpreted. A view renders the signals and calls the actions; it holds no session state.
- **In this ticket the live view opens its session on mount and closes it on unmount,** so the stream closes when you leave, as before. Ticket 08 should move `openSession`/`closeSession` to opening and closing a tab, and render `<Live session={...}/>` (in `views/live.tsx`) for the current tab. Streams then stay connected while hidden, and what arrived meanwhile is already in `entries`.
- **Routing is a signal, not the URL.** The token is in the fragment and is removed, so the URL is not used. Add a route to `Route`, a case to `app.tsx`, and a component in `views/`.
- **`useLoad(load)`** loads a view's data once as it mounts. It returns undefined until the data arrives, so a view shows complete or not at all. A failure replaces the view with the page's alert, as `run()` did. Use it for any view that needs data before it can show.

### Decisions

- **Behaviour while a view loads.** The old `show()` kept the previous view on screen until the new one's data arrived. Now the area is empty meanwhile, because the route changes first. Nothing else differs, and no test depended on it.
- **Views that wait for their data, as before.** The Handoff panel and the new-session form appear only once providers, and for the panel the default provider's models, are loaded. The suggestions view appears only once its first answer is in. Showing them earlier would race the tests' typing, so they keep the old order.
- **Every navigation remounts its view.** `route` carries a sequence number used as the key. Clicking "Quartermaster" on the list reloads it, and reopening a live session refetches it, as before.
- **`StartForm.chooseProvider` sets `model` to the first listed model** when none was chosen. A browser select does the same, and with a controlled select the signal has to say so. A listing for a provider no longer picked is dropped, a small race the old code had.
- **Live log entries keep stable keys** through a `WeakMap`. Removing the drafting choices from the middle of the log does not shift the DOM, such as an open `<details>`, onto the wrong item.
- **`stream_opened` clears the waiting-prompt map** before rebuilding the log. At the first open the map was always empty, so nothing visible changes. It matters once a session can be re-opened in place (tickets 06 and 08).
- **The header stays in `index.html`,** with its click handlers in `main.tsx`. Ticket 08 replaces the layout anyway.
- **Preact 11, not 10.** It was current, and `@preact/signals` 2.x supports it as a peer. The page uses nothing that changed between them.
