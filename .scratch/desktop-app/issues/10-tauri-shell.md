# 10: The Tauri shell and installer

**What to build:** A Windows app: a Tauri v2 window that starts the bundled `qm.exe serve` as a sidecar, reads its address line, opens the window on that address, and closes the sidecar's stdin when the window closes, so the core stops with it (ADR-0009). An installer installs it.

**Blocked by:** 04

**Status:** done

**Covers stories:** 1, 6, 63

- [x] A Tauri v2 project in the repo, with `qm.exe` as its sidecar; no logic beyond start, open, stop lives in Rust.
- [x] The window opens the address from `qm serve`'s first stdout line, token included in the fragment, and allows only that origin.
- [x] Closing the window closes the sidecar's stdin and waits for it to exit, so running sessions are ended as `app_closed`.
- [x] A build script builds `qm.exe` and then the app and its installer; README says how.
- [x] Checked: the installer installs (silent per-user install, `/S`, into `%LOCALAPPDATA%Quartermaster`); the installed app starts its own `qm.exe` on 127.0.0.1 and serves the page; closing the window exits 0 and leaves no `qm` process (ticket 11). Not done: clicking through the installer screens and the window by hand.

## Comments

**Layout.** `app/src-tauri/` is the Tauri v2 project: `src/main.rs` (all the Rust, about 120 lines), `tauri.conf.json`, `Cargo.toml`, `icons/` (Windows icons only, generated with `tauri icon` from a plain drawn PNG). `app/src/index.html` is a placeholder page shown only until the core prints its address, and that shows the core's stderr if it fails to start. The sidecar is `binaries/qm` (`externalBin`), which `scripts/build-app.ts` copies from `dist/qm.exe` to `app/src-tauri/binaries/qm-<triple>.exe`; Tauri installs it beside the app as `qm.exe`. `target/`, `binaries/` and `gen/` are gitignored. `@tauri-apps/cli` (v2) is a root dev dependency; `bun run build:app` runs `bun run build` and then `bun x tauri build` in `app/`.

**How the shell works.** It uses `tauri-plugin-shell`'s sidecar API from Rust only (no capability is granted to any page; the window's page is remote and gets no IPC). The window is made in `setup` on the placeholder page, with an `on_navigation` guard: before the address is known only `tauri.localhost` is allowed, after it only the core's origin. A thread reads the sidecar's events: the first stdout line is parsed, `open` must be `http://127.0.0.1:...`, and the window navigates to it (token in the fragment). Stderr is passed on to the app's stderr. On `RunEvent::Exit` the `CommandChild` is dropped, which closes the core's stdin (the plugin holds the pipe's write end only there), and the thread's "terminated" signal is awaited for up to 30 s; past that the core is killed with `taskkill /T /F` as a last resort.

**Checked here** (built with Rust 1.100.1 MSVC; `tauri build` → `quartermaster.exe` 11 MB, installer `Quartermaster_0.0.1_x64-setup.exe` 42 MB, NSIS, current-user install), by scripts that launch the built `target/release/quartermaster.exe` with `QM_HOME` in a temporary folder, `QM_SERVE_TOKEN` fixed and `QM_ANTHROPIC_BASE_URL` pointed at the test fake, and WebView2's debugging port open:
- a `qm.exe` child of the app appears (the bundled one beside the app), listening on 127.0.0.1 only; `GET /api/sessions` with the token 200, without it 401;
- the window shows the core's page (`http://127.0.0.1:<port>/`; the page has already removed the fragment), which renders the session list ("No sessions yet in …");
- setting `location.href` to `https://example.com/` from the page leaves the window on the core's origin;
- a session started through the core's API, with a turn mid-stream (fake provider holding its last chunk), then the window closed with `taskkill /PID` (WM_CLOSE, not forced): the app exits 0 in about 0.1 s, no `qm.exe` is left, and the record ends `interrupt, assistant_message, turn_usage, session_end {reason: "app_closed"}`; the token is not in the record.

**Not checked here (for a human, best alongside ticket 11):** running the installer and its UI, starting the installed app from the Start menu, and clicking through it (listing past sessions, running a session against a real provider) in the window itself. The installer is unsigned, so SmartScreen may warn.

**Note.** If the core dies while the app is open, the window keeps the page, which shows its requests failing; the app does not restart the core.

**Built in GitHub Actions** (2026-12-09, after the milestone). Developer machines need not have Rust: the `app` workflow builds `qm.exe`, the app and its installer on a Windows runner, uploads them as a run artifact, and attaches them to a GitHub release on a `v*` tag; a `ci` workflow runs the typecheck and tests on every pull request (ADR-0009, README).
