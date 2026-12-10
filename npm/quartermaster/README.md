# Quartermaster

A coding-agent harness for Windows, with a desktop app and a command line.

```powershell
npx @alanw707/quartermaster@latest    # open the desktop app once, without installing
npm install -g @alanw707/quartermaster
quartermaster                         # the desktop app
qm --help                             # the command line
npm uninstall -g @alanw707/quartermaster
```

A global install updates itself. When a new version is out, the app offers **Restart to update**. From a terminal, run `qm update`.

Windows x64 only. Needs Node 18 or later for the launcher; the app itself is prebuilt, so no Rust, Bun or build tools are needed. Sign in from the app's **Providers** view (bottom of the sidebar) or with `qm login <provider>`.

More: https://github.com/alanw707/quartermaster/blob/main/docs/install.md
