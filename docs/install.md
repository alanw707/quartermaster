# Installing Quartermaster on another Windows machine

Nothing needs to be built or installed first: no Rust, no Visual Studio or MSVC build tools, no Bun, no Node. GitHub Actions builds everything (`.github/workflows/app.yml`), and the machine only needs what Windows 11 already has:

- **WebView2**: the app's window. It is part of Windows 11; on Windows 10 the installer fetches it if it is missing.
- **PowerShell**: the shell tool's default. PowerShell 7 (`pwsh`) is used when it is installed, otherwise Windows PowerShell.
- **Git for Windows** is optional. Install it only if you want the `bash` shell setting.

## 1. Download

The repository is private, so download while signed in to GitHub, from one of these:

- **A release:** on the repository's **Releases** page, pick the newest `v*` release.
- **A one-off build:** on **Actions → App**, run the workflow (or open a recent run), then download the `quartermaster-windows` artifact. It is a zip of the same files.

With the GitHub CLI signed in, `gh release download --repo alanw707/quartermaster --pattern "*-setup.exe"` does the same.

Each release has:

| File | What it is |
|---|---|
| `Quartermaster_<version>_x64-setup.exe` | The installer. Use this one. |
| `Quartermaster_<version>_x64-portable.zip` | The same app unzipped, for when installers are blocked. |
| `qm.exe` | The command line alone. |
| `SHA256SUMS.txt` | Each file's SHA-256. |

To check a download, compare the output of `Get-FileHash <file>` with its line in `SHA256SUMS.txt` (case does not matter).

## 2. Install

**The installer.** Run the setup exe. It installs for the current user only, so no administrator rights are needed. It puts the app in `%LOCALAPPDATA%\Quartermaster` and adds a Start menu entry. To update, run a newer setup exe over it.

The exe is not code-signed, so SmartScreen shows "Windows protected your PC". Choose **More info → Run anyway**. If the browser flags the download, keep it from the browser's download list.

**The portable zip.** Use this when policy blocks installers. Unzip it anywhere you can run programs from, and run `quartermaster.exe`. Keep `qm.exe` in the same folder: the app starts it as its core.

**The command line (optional).** `qm.exe` sits beside `quartermaster.exe` in the install folder. To use `qm` in a terminal, add that folder to your user `PATH`, or copy `qm.exe` to a folder that is already on it.

## 3. Sign in

Open **Providers**, at the bottom of the sidebar, and log in. GitHub Copilot shows a device code to enter at GitHub's address. Codex opens your browser to sign in with ChatGPT; if a work browser cannot hand the sign-in back, paste the address it ended on. From a terminal, `qm login <provider>` does the same.

Credentials, sessions and settings go in `%USERPROFILE%\.quartermaster`; set `QM_HOME` to put them elsewhere. Nothing is shared with any other machine.

If the network needs a proxy, set `HTTPS_PROXY` (and `HTTP_PROXY`) in your user environment before starting the app. `~/.quartermaster/network.jsonl` lists every request Quartermaster made, which helps if a sign-in is being blocked.

## Uninstall

Use **Settings → Apps → Installed apps → Quartermaster → Uninstall**. This leaves `%USERPROFILE%\.quartermaster` in place; delete that folder too to remove sessions and credentials.

## Cutting a release (on the development machine)

```powershell
bun run version 0.1.0
git commit -am "Release 0.1.0"
git tag v0.1.0
git push origin main v0.1.0
```

The App workflow checks that the tag names the version in the four version files, builds the app, and publishes the release (about 5–13 minutes).
