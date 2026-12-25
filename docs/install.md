# Installing Quartermaster on another Windows machine

Nothing needs to be built or installed first: no Rust, no Visual Studio or MSVC build tools, no Bun, no Node. GitHub Actions builds everything (`.github/workflows/app.yml`), and the machine only needs what Windows 11 already has:

- **WebView2**: the app's window. It is part of Windows 11; on Windows 10 the installer fetches it if it is missing.
- **PowerShell**: the shell tool's default. PowerShell 7 (`pwsh`) is used when it is installed, otherwise Windows PowerShell.
- **Git for Windows** is optional. Install it only if you want the `bash` shell setting.

## The quick way: npm

With Node 18 or later on the machine:

```powershell
npx @alanw707/quartermaster@latest
```

This opens the app once without installing it. Keep the `@latest`: npx caches what it downloads, and without it a later run can reuse an older copy. To keep it, install it globally. That gives two commands: `quartermaster` opens the app, and `qm` is the command line.

```powershell
npm install -g @alanw707/quartermaster
```

The exes come from npm as `@alanw707/quartermaster-win32-x64`, a required dependency pinned to the launcher version, so a company npm mirror works the same as the public registry. Nothing is fetched from github.com. Files npm writes carry no download mark, so SmartScreen does not prompt.

An npm install updates itself (see **Update** below). `qm --version` shows the version you have. To uninstall, run `npm uninstall -g @alanw707/quartermaster` (see **Uninstall** for your data).

If something goes wrong:

- **The platform package is missing:** Check that your registry or mirror serves both packages at the same version, then reinstall. Older launchers also skipped binaries when optional dependencies were disabled.
- **`EBADPLATFORM` or no exes:** the machine is not Windows x64. Quartermaster is built for Windows x64 only.
- **A 404 or `E401` behind a company registry:** the mirror may not carry the `@alanw707` scope yet. Ask for it to be added, or install one time from the public registry with `--registry https://registry.npmjs.org`.

Then go to **3. Sign in**. Steps 1 and 2 are the route without npm.

## 1. Download

Download from one of these:

- **A release:** on the [Releases page](https://github.com/alanw707/quartermaster/releases), pick the newest `v*` release.
- **A one-off build:** on **Actions → App**, run the workflow (or open a recent run), then download the `quartermaster-windows` artifact. It is a zip of the same files.

With the GitHub CLI, `gh release download --repo alanw707/quartermaster --pattern "*-setup.exe"` does the same.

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

**The desktop shortcut.** The setup exe offers one on its last page, ticked already. A global npm install (`npm install -g`) gets one the first time you run `quartermaster`; delete it and it stays deleted. `npx` and the portable zip make none.

**The portable zip.** Use this when policy blocks installers. Unzip it anywhere you can run programs from, and run `quartermaster.exe`. Keep `qm.exe` in the same folder: the app starts it as its core.

**The command line (optional).** `qm.exe` sits beside `quartermaster.exe` in the install folder. To use `qm` in a terminal, add that folder to your user `PATH`, or copy `qm.exe` to a folder that is already on it.

## 3. Sign in

Open **App menu → Settings → Providers** and log in. GitHub Copilot shows a device code to enter at GitHub's address. Codex opens your browser to sign in with ChatGPT; if a work browser cannot hand the sign-in back, paste the address it ended on. From a terminal, `qm login <provider>` does the same.

Credentials, sessions and settings go in `%USERPROFILE%\.quartermaster`; set `QM_HOME` to put them elsewhere. Nothing is shared with any other machine.

The Windows app and `qm.exe` use Windows certificate trust for HTTPS. Run as a standard user. For certificate errors on a managed network, ask IT to verify the proxy’s root certificate. Do not disable TLS verification.

If the network needs a proxy, set `HTTPS_PROXY` (and `HTTP_PROXY`) in your user environment before starting the app. `~/.quartermaster/network.jsonl` lists every request Quartermaster made, which helps if a sign-in is being blocked.

## Update

**npm install (`npm install -g`).** The app checks for a newer version at launch and every six hours. It also checks when you come back to the window an hour or more after the last check. When it finds one, a quiet banner at the foot of the sidebar says **Quartermaster X.Y.Z is ready**, with **What's new** (the release notes) and **Restart to update**.

- **Restart to update** quits the app, runs `npm install -g @alanw707/quartermaster@X.Y.Z` into the same npm prefix, and reopens the app. Windows will not replace a running exe, so a small helper (`update.js` in the launcher package) does the install once the app has closed.
- **A running session is never interrupted unasked.** If a turn is running or a session is waiting for you, Restart asks first. **Restart when they finish** waits until none is busy; **Restart now** goes ahead. Either way, sessions end as `app_closed`, as on any quit, and can be continued afterwards.
- **If npm fails,** the helper reopens the version you had. The banner then says the update did not install. **Open log** shows npm's output, which is kept in `%USERPROFILE%\.quartermaster\update.log`.
- **From the command line:** `qm update` installs the newest version, and `qm update --check` only says whether one is out. It refuses while the app or a `qm run` is open from the same install.

The check asks the registry npm would install from, read from `npm_config_registry` and your `.npmrc` files. A registry set for the `@alanw707` scope wins, so a company mirror is used as it is for installing. The check is one request, written to the network log as `npm update check` like every other call the app makes. If it fails, nothing is shown. To turn it off, set `"updates": { "check": false }` in Settings or `config.json`, or set `QM_UPDATE_CHECK=0`.

**npx.** `npx @alanw707/quartermaster@latest` fetches the newest version itself, so it never shows the banner.

**The installer or the zip.** These do not update themselves. Download the new version from the [Releases page](https://github.com/alanw707/quartermaster/releases) and install it over the old one; your data in `%USERPROFILE%\.quartermaster` stays.

## Uninstall

How to remove the app depends on how you installed it:

- **npm:** `npm uninstall -g @alanw707/quartermaster`. Delete the desktop shortcut yourself. A copy that `npx` ran is only in npm's cache. `npm cache clean --force` clears it, but there is no need to.
- **The installer:** **Settings → Apps → Installed apps → Quartermaster → Uninstall**.
- **The portable zip:** delete the folder.

Each way leaves `%USERPROFILE%\.quartermaster` in place. Delete that folder too to remove your sessions and credentials.

Deleting one session (**Delete** in the app's sidebar, or `qm sessions delete <session>`) moves its record to `%USERPROFILE%\.quartermaster\trash\sessions`. Empty that folder to remove deleted sessions for good.

## Cutting a release (on the development machine)

```powershell
bun run version X.Y.Z
git commit -am "Version X.Y.Z"
git tag -a vX.Y.Z -m "Quartermaster X.Y.Z"
git push origin main vX.Y.Z
```

Use the normal local typecheck and affected tests before release. The version commit does not need another local full suite when CI covers the same source.

The App workflow checks the tag, builds once and uploads the Windows package. A separate smoke job verifies its checksums and exercises the packaged desktop app. Only a passing tagged build and smoke check can publish to GitHub and npm.

For a failure, inspect `gh run view RUN_ID --log-failed`. After resolving a transient problem, use `gh run rerun RUN_ID --failed` to reuse a successful build within the same run. A full rerun, expired artifact or changed source requires a new build. If the same failure repeats, investigate before retrying.

The workflow installs the published Windows package before publishing the launcher, then installs the launcher separately. Both installs must match the built executables before GitHub announces the release. If registry propagation exceeds 45 minutes, retry the failed job with the original artifacts. Never move a published tag. Prereleases use the `next` dist-tag instead of `latest`.

Both packages use [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) through GitHub Actions OIDC. In each package’s npm settings, the trusted publisher must match owner `alanw707`, repository `quartermaster`, workflow filename `app.yml` and environment `npm-publish`. Enable direct `npm publish` for each package. The GitHub environment allows only tags matching `v*`. The publish job uses a GitHub-hosted Windows runner, Node.js 24, npm 11.5.1 or later and `id-token: write`. No persistent npm credential is required.

If authentication fails, check both trusted publisher entries, including case, the environment’s tag policy and the repository URL in each staged manifest. An npm dry run only validates packaging. Verify a real release by checking the publish job and both package versions on the public registry.

`bun run npm:stage` builds the two packages into `dist/npm/` locally; `npm pack` there shows exactly what would be published.
