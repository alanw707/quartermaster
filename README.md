# Quartermaster

[![Windows CI](https://github.com/alanw707/quartermaster/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/alanw707/quartermaster/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@alanw707/quartermaster)](https://www.npmjs.com/package/@alanw707/quartermaster)
[![License: MIT](https://img.shields.io/badge/license-MIT-26765b)](LICENSE)

**A Windows coding agent that shows you what goes into every model request.** Work in the desktop app or the `qm` CLI. Inspect the prompts, files and tool results the model received, see what came from cache, and check the changes before accepting them.

[Download for Windows x64](https://github.com/alanw707/quartermaster/releases/latest) · [Quick start](#quick-start) · [Context savings](#measured-context-savings) · [User guide](docs/guide.md) · [Contributing](#contributing)

![Quartermaster showing an empty-cart bug investigation beside the Usage panel and its token breakdown](docs/images/quartermaster.png)

*Desktop preview with a sample project and simulated provider responses. The savings figures below come from a separate analysis of recorded sessions.*

## Quick start

Download the **setup executable** or **portable ZIP** from [Releases](https://github.com/alanw707/quartermaster/releases/latest). For the portable version, extract the ZIP and keep the two executables together. Neither download requires Node.js.

With Node.js 18 or later, you can also launch the desktop app from PowerShell without a global install.

```powershell
npx @alanw707/quartermaster@latest
```

1. Open **App menu → Settings → Providers** and connect an Anthropic API key, GitHub Copilot or Codex. Review [provider access and costs](docs/guide.md#providers-and-login) first. The Copilot and Codex integrations are unofficial.
2. Select **New session** and pick a model. It works in `Documents\Quartermaster` unless you choose another project you trust. Project configuration applies automatically. The agent edits files and runs commands without asking, so open only folders you trust.
3. Give the agent a small task. Try *“Trace how this project handles a failed request. Show the relevant files and suggest one test before editing.”*
4. Open **Tools → Usage** to explore the token breakdown. Choose **Inspector** to see what a particular request contained.

Prefer a terminal? Install once with `npm install -g @alanw707/quartermaster`. Run `qm help` for commands or `quartermaster` to open the desktop app. See [installation, updates and removal](docs/install.md).

## How it works

| When you need to… | Try this |
| --- | --- |
| Investigate a long build log | Quartermaster keeps the full output locally and can send a shorter preview. [Search the stored output](docs/guide.md#searching-a-stored-output) for the relevant lines. |
| Change direction mid-task | **Steer** redirects active work. **Queue** saves a message for the next turn. [See the controls](docs/guide.md#workflows-goals-and-workers-in-the-desktop-app). |
| Coordinate a larger change | Set a goal, define checks and delegate independent tasks to workers. Follow progress in one conversation. [Explore workflows](docs/guide.md#workflows-goals-and-workers-in-the-desktop-app). |
| Pick up work near the context limit | A [handoff](docs/guide.md#handoffs) starts a fresh session with a brief. Automatic handoffs stay in the same conversation. |
| Review the result | Inspect file changes, run [project checks](docs/guide.md#check-work-before-accepting-it) and see which results are still current. |

## Measured context savings

In **2,606 requests across 56 coding sessions**, Quartermaster used an estimated **31.2% fewer input tokens** than resending full tool output on every request. That’s about 40,400 fewer tokens per request.

| Requests per session | Sessions | Requests analyzed | Estimated input reduction |
| --- | ---: | ---: | ---: |
| 1–9 | 20 | 124 | 14.4% |
| 10–99 | 29 | 618 | 18.7% |
| 100+ | 7 | 1,864 | 32.4% |
| **Overall** | **56** | **2,606** | **31.2%** |

The seven longest sessions accounted for most requests. The **median session saved 13.8%**. Results vary with the size of tool outputs and how often later requests reuse them.

<details>
<summary>How we measured the savings</summary>

We analyzed one developer’s local sessions. We excluded benchmark and temporary runs, requests without reported input usage, and sessions with missing originals or character-based estimates.

Providers reported 231.9 million input tokens, including cache reads. We used `o200k_base` to estimate the omitted text and added it back to the same requests for a 337.2 million-token baseline. Tool previews accounted for 58.3 million tokens saved and short references for another 47.0 million. Together, these reduced **tool-result text by 39.9%**.

This comparison holds the sequence of requests fixed. Billing depends on provider pricing and cache discounts. See the [calculation and limitations](docs/context-usage.md#context-savings).

</details>

In the development build, expand **Context savings** in **Usage** for your own totals, or open an **Inspector** request for a per-result comparison.

## Privacy and permissions

Quartermaster stores session history and credentials under `%USERPROFILE%\.quartermaster` by default. The provider receives the content sent with each request, which can include source code and command output. Review [project settings](docs/guide.md#settings) before opening unfamiliar folders. Keep credentials, raw requests and private logs out of public issues.

## Contributing

[Report a bug](https://github.com/alanw707/quartermaster/issues/new) with the Windows version, `qm --version`, steps to reproduce, and the expected and actual behavior. For code changes, start with [the build instructions](docs/guide.md#build-from-source) and run the checks below from the repository root with [Bun](https://bun.sh) 1.4 or later.

```powershell
bun install --frozen-lockfile
bun run typecheck
bun run test:affected
```

Include the checks you ran in your pull request. For UI changes, a screenshot using sample data helps reviewers reproduce the result.

[Desktop build](docs/guide.md#the-desktop-app) · [Testing](docs/guide.md#tests) · [Architecture and tech stack](docs/architecture.md) · [Architecture decisions](docs/adr/) · [Glossary](GLOSSARY.md)

## License

[MIT](LICENSE) © 2026 Alan Wang. Run `qm license` in a source build to read the full terms.
