# The desktop app is a Tauri window over `qm serve`

The app is a Tauri v2 window whose web UI talks to the core over localhost. The core is `qm serve`, the same Bun-compiled `qm.exe` that the CLI uses, started by the app as a sidecar. The core stays on Bun and owns sessions, tools, records and cost; the window only renders and sends the user's input. Several sessions can run at once in one core.

All Chromium-based shells render alike on Windows (Electron bundles Chromium; Tauri and Electrobun use WebView2), so the choice turned on footprint, maturity and fit with a Bun core. Tauri's installer is a fraction of Electron's, its updater and installers are proven, and a sidecar is exactly the separate core process we want anyway.

## Considered Options

- **Electron.** Mature and familiar, but its main process is Node, so it would still spawn `qm` as a child and ship Chromium, Node and Bun together (~250–320 MB).
- **Electrobun.** Bun in-process is the neatest fit, but its Windows support and updater are the least proven (updater path bugs fixed in May 2026).
- **An Edge `--app` window.** No installer, tray or menus; fine for development only.
- **The core embedded in the app's runtime.** Rejected: the core uses Bun-only APIs (`Bun.spawn`, `Bun.serve`, `Bun.stdin`), and a separate process keeps tool calls and record reads off the UI thread.

## Consequences

The UI knows only the localhost API, so the shell can be swapped later by redoing a thin layer. Tests drive `qm serve` over HTTP with the fake providers, as milestone one drove `qm run`; a few Playwright tests drive the real window. The app adds a small Rust layer and depends on the WebView2 version installed with Windows.

Building that layer needs the Rust toolchain and the MSVC build tools, which some work machines cannot install. The app and its installer are therefore built in GitHub Actions on Windows runners that carry both (added 2026-12-09); no developer machine needs Rust, and running the app needs neither Rust nor Bun.
