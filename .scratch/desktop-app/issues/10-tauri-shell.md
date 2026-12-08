# 10: The Tauri shell and installer

**What to build:** A Windows app: a Tauri v2 window that starts the bundled `qm.exe serve` as a sidecar, reads its address line, opens the window on that address, and closes the sidecar's stdin when the window closes, so the core stops with it (ADR-0009). An installer installs it.

**Blocked by:** 04

**Status:** ready-for-agent (needs the Rust toolchain on the build machine)

**Covers stories:** 1, 6, 63

- [ ] A Tauri v2 project in the repo, with `qm.exe` as its sidecar; no logic beyond start, open, stop lives in Rust.
- [ ] The window opens the address from `qm serve`'s first stdout line, token included in the fragment, and allows only that origin.
- [ ] Closing the window closes the sidecar's stdin and waits for it to exit, so running sessions are ended as `app_closed`.
- [ ] A build script builds `qm.exe` and then the app and its installer; README says how.
- [ ] Checked by hand: the installer installs; the app starts, lists past sessions, runs a session; closing it leaves no `qm` process.
