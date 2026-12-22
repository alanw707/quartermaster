# Can commands be sandboxed on Windows without admin rights or WSL?

Throwaway prototype, 2026-12-22, Windows 11 Pro 26300. **Yes for writes, with everyday tools working. Not for the network.**

| | Low integrity | Write-restricted token | AppContainer |
|---|---|---|---|
| Writes outside the project blocked | yes | yes | yes |
| Network blocked | **no** | **no** | yes |
| Reads outside the project | allowed | allowed | blocked |
| Git, Bun, Node, PowerShell 5 and 7 | all work | Node and Bun cannot start a child with pipes (EPERM) | Git and PowerShell 7 refused: their folders need a grant each |
| HTTPS | works | fails in curl, Git and PowerShell; works in Bun | works when allowed |

**Low integrity** is the one to build on. The process runs as the user with a low label, and only folders labelled low can be written.

On a copy of this repository (33,217 files) typecheck, 48 tests, Git and npm all worked inside, no slower than outside. Writing to the user folder and the registry was refused.

## What a real version must solve

- **Setup is slow:** labelling 33,217 files took 81 s, once per project. It also changes the folder's permissions, so it has to be undone when sandboxing is switched off.
- **Package caches** are outside the project: `bun install` failed until its cache was moved. Each tool needs one.
- **The network stays open, and files elsewhere can be read,** so a command could still send out what it reads. Blocking needs AppContainer, or a one-time firewall setup as administrator (not tried).
- **Later runs:** a command can still change `.git/hooks` or a package script that later runs outside the sandbox.
- A folder labelled low can also be written by other low-integrity programs.

## How it was tested

`probe.ps1` (16 probes per method), `spawn.ps1` (child processes and HTTPS), `real.ps1` (the repository copy). The restricted and AppContainer probes gave the same results from an ordinary terminal and from inside the Claude app; low integrity ran only from inside it. The container's network results come from a first run that started commands directly; started through `cmd`, `curl` was refused before it reached the network.
