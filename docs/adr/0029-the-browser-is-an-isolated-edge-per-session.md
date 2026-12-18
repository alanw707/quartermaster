# The browser is an isolated Edge per session, limited to approved origins

The model cannot see the app it builds (milestone fourteen). To let it, a session gets a browser of its own. That browser must never be the developer's: their profile holds sign-ins, cookies, saved passwords and extensions that a model has no business reaching, and a page the model opens must not change what the developer's own browser holds.

## Decisions

- **The installed Microsoft Edge, driven by Playwright** (`playwright-core`, `channel: "msedge"`), as the test suite already drives it. Quartermaster ships no browser. `playwright-core` is a run-time dependency of the core; `bun build --compile` bundles it into `qm.exe`, and it is loaded (a dynamic import) only when a session first browses.
- **A fresh profile per session.** `SessionBrowser` (`src/browser/session-browser.ts`) launches Edge with a persistent context in a folder made for it, `<QM_HOME>/browser-profiles/<session id>-<random>.pid<owner>`, never the developer's Edge profile. Playwright's own launch arguments turn off extensions, first-run, sync-prone background services and the default-browser check. Nothing carries between sessions: a cookie or `localStorage` set in one is absent in the next. The folder lives under QM_HOME, not the session's outputs folder, which the model's read tools may read.
- **Lazy, and closed with the session.** Nothing starts, and Playwright is not even loaded, until the first use. `Session.end` closes it: Edge shuts and the profile folder is deleted. On first browser use, cleanup skips folders whose owning process is still running. This also protects standalone visual checks. Older folders use the session running mark.
- **One page per session**, headless by default (visible on request), with a navigation timeout (30 s by default). A page the browser opens on its own (a popup, `target=_blank`) is closed.
- **A crash is reported, then restartable.** If Edge exits or its page crashes, the call in flight or the next one fails with `BrowserCrashed`, `onCrash` is told (ticket 02 records it), the crashed profile is deleted, and the call after starts a fresh Edge in a fresh profile.
- **Origins are approved** (ticket 02): the session's `browser.origins`, by default `http://localhost:*` and `http://127.0.0.1:*`, are checked before every navigation; a navigation elsewhere is refused and recorded. No downloads (`acceptDownloads: false`), no uploads from outside the session's folder, no credentials typed by the model.
- **Evidence is attached to checks** (ticket 03): screenshots, stored by SHA-256, and console errors attach to the acceptance criterion or check they support, in the record and the Checks tab.

## Considered Options

- **The developer's own Edge or Chrome, through an extension or CDP attach.** Rejected: it hands the model the developer's sign-ins and cookies, and what it does stays in their browser.
- **Playwright's bundled Chromium.** Rejected: a large download on every machine, when Edge is on every Windows machine already.
- **One browser shared by every session, a context each.** Rejected for now: one crash would take every session's page with it, and a separate process per session is the simpler isolation to reason about; startup is under a second.
- **`chromium.launch()` with Playwright's own temporary profile.** Rejected: the profile folder is then Playwright's to place and clean; ours, under QM_HOME and named for its session, is deleted by us and can be found if a hard exit leaves it.

## Amended in 0.5.15: one Edge per process, a context per session

A chief and each of its in-process workers each launched an Edge of their own (arch review #27), and so did every session of `qm serve`. From 0.5.15 the Edge process is shared, and the session is isolated by its browser context instead of by its process:

- **One Edge per process and `headless` setting.** `SessionBrowser` leases the process's Edge (`chromium.launch`, `channel: "msedge"`): the first session to browse launches it, each holder is counted, and the last to close shuts it. A session with a visible window and one without use two.
- **A context per session.** Each session browses in a browser context of its own (`browser.newContext`, with no downloads, service workers blocked and its own viewport and origin checks), never one another session made. A context keeps its cookies, `localStorage` and cache in memory, apart from every other context and never on disk, so the isolation the per-session profile gave holds: nothing carries between sessions, and nothing reaches the developer's Edge profile.
- **No profile folder of ours.** The process's own profile is Playwright's temporary one, which holds no session's data (contexts are off the record). `<QM_HOME>/browser-profiles` is no longer written; the sweep still removes folders an older qm left there.
- **A crash takes every session on that Edge.** When Edge exits, each session using it is told (`BrowserCrashed`, `onCrash`) and the next use launches a fresh Edge with a fresh context. A page that crashes takes only its own session's context. This was the reason the shared option was rejected above; it is accepted now because a restart is under a second and is reported to every session it touches, while one Edge per worker cost a process each.
