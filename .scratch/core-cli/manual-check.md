# Manual check against the real services (ticket 13)

A person runs this, because it spends real money and needs a real console. Run it in Windows Terminal (PowerShell), not through Claude Code, so that Ctrl+C and typed input behave as they will for a user. Budget: well under 100 Copilot credits, well under $1 on Anthropic, and a small share of a ChatGPT plan's limit.

Order: Copilot first, then Anthropic. Codex is run once ticket 14 is done.

Record each step's result in the **Result** column as you go (`ok`, or what happened). Session ids are printed by `qm sessions`. Claude can read the session records afterwards and write up the findings; you need only note what you saw in the console.

## 0. Setup

```powershell
cd D:\Git\quartermaster
bun run build
$qm = "D:\Git\quartermaster\dist\qm.exe"
& $qm --version
New-Item -ItemType Directory -Force C:\qm-check | Out-Null
Copy-Item src\runner.ts C:\qm-check\notes.ts
Set-Content C:\qm-check\hello.txt "hello from the manual check"
cd C:\qm-check
```

`notes.ts` is there to be read in turn 1: it pushes the request prefix past the provider's minimum cacheable length (1,024 tokens for Sonnet 4.6), so turn 2 can show cached reads.

| # | Step | Result |
|---|---|---|
| 0.1 | `qm --version` names the commit you built from | |

## S. The session script

Each provider section below runs this script in one session. Before each run, reset the file: `Set-Content C:\qm-check\hello.txt "hello from the manual check"`.

| # | Turn | What to check |
|---|---|---|
| S.1 | `Read notes.ts and tell me in one sentence what the Session class does.` | The read runs without a prompt; four usage lines appear on stderr. Real token figures, `counted locally`, or `cached tokens not reported`? |
| S.2 | `Now in one sentence, what does interrupt() do?` | `turn 2 tokens:` shows **cached-read above zero**; no `notice: ... no cache benefit` line |
| S.3 | `Change the text in hello.txt to "edited by qm".` | Answer `y`; the file changes |
| S.4 | `Run the command: Get-ChildItem` | Answer `y`; output is shown |
| S.5 | `Write a 600-word essay about lighthouses.` | Press **Ctrl+C once** while it streams. Turn stops with `qm: the turn was interrupted.`; session stays open |
| S.6 | `Run the command: ping -n 30 127.0.0.1` | Answer `y`, then **Ctrl+C once** while ping runs. Turn stops; Task Manager shows no `PING.EXE` left |
| S.7 | `Say hi.` | Works normally after both interruptions |
| S.8 | (empty prompt) | **Ctrl+C once** (a hint appears), then **again within two seconds**. The session ends |

## A. Copilot

| # | Step | Result |
|---|---|---|
| A.1 | `& $qm login copilot` (add `--enterprise <domain>` if your account is GHE). The device-code flow completes in the browser | |
| A.2 | `& $qm models` lists models with context limits. Note whether `claude-sonnet-4.6`, `gpt-4.1` and `gpt-5.3-codex` appear, spelled exactly so | |
| A.3 | `& $qm run --provider copilot --model claude-sonnet-4.6` (Anthropic messages wire), then the session script S.1 to S.8 | |
| A.4 | `& $qm cost <id>` prints one row per turn; `& $qm request <id> 1 > $null` and `& $qm request <id> 3 > $null` each print `Verified:` | |
| A.5 | `& $qm run --provider copilot --model gpt-4.1` (chat completions): S.1 and S.2 only, then Ctrl+C twice. Real figures? Cached-read on turn 2? Cost will say `price unknown` | |
| A.6 | `& $qm run --provider copilot --model gpt-5.3-codex` (responses wire, **never tested**): S.1 and S.2 only. Does it work at all? | |
| A.7 | Later: compare `qm sessions`' Copilot total with GitHub's billing page for Copilot premium requests. Note both figures | |

## B. Anthropic API (`claude-sonnet-4-6`)

Uses an API key from the Anthropic Console, not a Claude subscription (ADR-0005).

| # | Step | Result |
|---|---|---|
| B.1 | `& $qm login anthropic`, paste the key. (Note: the key is echoed as you paste it.) | |
| B.2 | `& $qm run --provider anthropic --model claude-sonnet-4-6`, then S.1 to S.8 | |
| B.3 | `& $qm cost <id>`; `& $qm request <id> 1 > $null` and `& $qm request <id> 3 > $null` each print `Verified:` | |
| B.4 | After an hour or so, compare `qm cost <id>`'s total with the Anthropic Console's usage/cost page for the day. Note both figures | |

## C. Codex (after ticket 14)

| # | Step | Result |
|---|---|---|
| C.1 | `& $qm login codex`. The ChatGPT sign-in completes in the browser | |
| C.2 | `& $qm models codex` lists the models | |
| C.3 | `& $qm run --provider codex --model gpt-6-luna` (Pi's table, and so `qm models codex`, is stale; real accounts refuse its models), then S.1 to S.8. Cost lines say `notional` | |
| C.4 | `& $qm cost <id>`; `& $qm request <id> 1 > $null` prints `Verified:` | |
| C.5 | Note how much of the plan's usage limit the session used, if ChatGPT's settings show it | |

## D. Optional

| # | Step | Result |
|---|---|---|
| D.1 | Copy `dist\qm.exe` to a machine with no Bun or Node, run `qm --version` and `qm help` | |
| D.2 | Leave a Copilot session idle for 30+ minutes (token lifetime), then send a turn. It works; the record shows a renewal | |

## After the run

Tell Claude the session ids (or just "done"; it can find them with `qm sessions`) and the usage-page figures. Claude reads the records and fills in ticket 13's `## Comments` and the spec's Further Notes.
