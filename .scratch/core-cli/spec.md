# Milestone one: command-line core

Status: done (2026-12-08; the Anthropic manual run and the billing comparisons are deferred, see ticket 13)

## Problem Statement

I use GitHub Copilot at work through harnesses that hide what they send to the model and what each turn costs. Copilot now bills by token, so I pay for context I cannot see, and I have no record I can go back to in order to learn where a session's tokens went.

## Solution

A command-line harness, `qm`, that runs one coding session against Copilot, or against the Anthropic API with an API key, with a small set of file and shell tools. It writes a complete session record as it goes, from which any request it sent can be rebuilt exactly, and it prints the token usage and cost of every turn. There is no UI in this milestone; it exists to prove the provider layer, the record format and the cost maths that everything later rests on.

## User Stories

1. As a developer, I want to log in to Copilot from the command line with a device code, so that I can use my work subscription without pasting tokens.
2. As a developer, I want my login to persist between runs, so that I am not asked to log in every session.
3. As a developer, I want to log out, so that my credentials are removed from the machine.
4. As a developer, I want to list the models Copilot offers me with each one's context limit, so that I can choose knowing the real limit and not the native provider's.
5. As a developer, I want to start a session in the current folder with a chosen model, so that the agent works on my project.
6. As a developer, I want to type a message and see the model's reply stream as it arrives, so that I am not waiting on a blank screen.
7. As a developer, I want the agent to read files, so that it can understand my code.
8. As a developer, I want the agent to write new files and edit existing ones, so that it can make changes.
9. As a developer, I want the agent to run shell commands in PowerShell on Windows, so that it can run my tests and tools.
10. As a developer, I want to be asked before each file write and each shell command, so that nothing changes without my say.
11. As a developer, I want to allow edits without asking while still being asked about commands, so that I can move faster when I trust the task.
12. As a developer, I want to deny a tool call and have the model told it was denied, so that it can try another way.
13. As a developer, I want to interrupt a running turn, so that I can stop a mistake early.
14. As a developer, I want an interrupted turn to be recorded as interrupted, so that the session record stays truthful.
15. As a developer, I want large tool output to be capped before it reaches the model, so that one command cannot flood the context.
16. As a developer, I want to see after every turn the input, output, cached-read and cache-write tokens, so that I know what the turn consumed.
17. As a developer, I want to see after every turn its cost in credits and in dollars, so that I know what it cost me.
18. As a developer, I want a running session total after every turn, so that I can tell when a session is getting expensive.
19. As a developer, I want to see how full the context window is after every turn, as a share of the model's limit, so that I can tell when a session is getting long.
20. As a developer, I want a warning when a single turn costs more than a threshold I set, so that expensive turns do not pass unnoticed.
21. As a developer, I want a warning when the context passes a share of the window I set, so that I know it is time to wrap up.
22. As a developer, I want cost to be marked as counted locally when the provider reports no usage, so that I know how far to trust the figure.
23. As a developer, I want every session to write an append-only session record, so that nothing that happened is lost or rewritten.
24. As a developer, I want the session record to capture every event that shaped a request (system prompt, tool definitions, messages, tool results, model and settings), so that the record alone explains each request.
25. As a developer, I want failed and retried requests recorded as well as successful ones, so that I can see what really went over the wire.
26. As a developer, I want to print any past request of a session exactly as it was sent, so that I can see what the model saw.
27. As a developer, I want that reprinted request verified against a hash of the bytes actually sent, so that I know the record is faithful and not a guess.
28. As a developer, I want to be told clearly when verification fails, so that a broken record is never shown as trustworthy.
29. As a developer, I want credentials never to appear in the session record, so that I can share a record with a colleague.
30. As a developer, I want to list my past sessions with their date, model, turn count and cost, so that I can find one again.
31. As a developer, I want to print a per-turn cost and token table for any past session, so that I can study where it went.
32. As a developer, I want session records to stay on my machine, so that company code does not leave it.
33. As a developer, I want the tool definitions sent to the model to be a small fixed set, so that I am not paying for definitions I do not use.
34. As a developer, I want the start of each request to stay byte-identical from turn to turn, so that the provider's prompt cache is used.
35. As a developer, I want to see when a turn got no cache benefit, so that I can spot what broke the cache.
36. As a developer, I want a clear message when the provider rejects a request or is unreachable, so that I know whether to retry.
37. As a developer, I want a session whose process died to leave a readable record up to the last event, so that a crash costs me nothing I had already paid for.
38. As a teammate, I want to install and run `qm` as a single executable, so that I do not need to set up a toolchain.
39. As a teammate, I want prices to come from a table I can read and update, so that cost stays right when rates change.
40. As a developer, I want to add an Anthropic API key, so that I can run sessions outside my work subscription.
41. As a developer, I want that API key stored with my other credentials and never written to a session record, so that it cannot leak through a shared record.
42. As a developer, I want to choose the provider as well as the model when I start a session, so that I control who is billed.
43. As a developer, I want cost for an API-key session shown in dollars from that provider's own prices, so that the figure matches my invoice.
44. As a developer, I want every cost figure labelled with its provider and unit, so that Copilot credits and API dollars are never added together by mistake.
45. As a developer, I want the session list to show each session's provider, so that I can compare what the same kind of work costs on each.

## Implementation Decisions

- Two providers in this milestone: Copilot, and the Anthropic API by API key. The second exists so that nothing above the provider gateway can depend on Copilot's behaviour, and so the cost model is tested against two billing styles before the record format hardens. Anthropic was chosen because it reports cached-read and cache-write tokens separately and prices them explicitly, which is the sharpest test of the cost maths.
- Added 2026-12-08: a third provider, OpenAI Codex by ChatGPT sign-in (ticket 14, ADR-0007). It is a third billing style, a subscription with no per-token bill, so its cost is shown as notional dollars.
- Each provider has its own price table, and each cost figure carries its provider and unit.

- TypeScript on Bun, Windows first. Distributed as a single compiled executable.
- Pi's provider layer and agent loop are used as libraries; tools, the session record and cost are our own (ADR-0001).
- Copilot is reached through the endpoint route with device-flow login, not the official SDK (ADR-0004). Context limits are read from Copilot's model listing at runtime.
- The session record is one append-only JSONL file per session and is the source of truth. Every request must be a pure function of the events before it. A hash of the bytes actually sent is recorded with each request and used to verify any rebuild (ADR-0003).
- Message blocks are stored once and referenced, so a session's record does not grow with the square of its length.
- Auth headers and tokens are never written to the record.
- The modules, each with a narrow interface:
  - **Session record**: append an event; read a session's events; rebuild and verify a request.
  - **Provider gateway**: log in, list models, send a request and stream the response, reporting usage when the provider gives it. This wraps Pi's provider layer and is the only module that knows which provider is in use.
  - **Session runner**: drives one session's turns, records every event before acting on it, and asks for permission before tool calls.
  - **Tools**: read, write, edit, shell. The set is fixed for the session (ADR-0006).
  - **Cost**: turns usage plus a price table into credits and dollars, per turn and per session; counts tokens locally when usage is missing and marks the result as such.
  - **Command line**: login, logout, models, run, sessions, and inspecting a session's requests and costs.
- Two permission levels: ask before every write and command, or allow edits and ask for commands.
- No compaction in any form (ADR-0002). In this milestone a session that fills its context warns and then fails at the provider's limit; handoffs arrive in a later milestone.
- The SQLite index is not built in this milestone. Listing sessions reads the record files directly.

## Testing Decisions

- A good test drives the harness the way a user does and asserts on what a user could observe: what was printed, what is in the session record, what changed on disk. It does not assert on internal calls.
- One seam: the provider's HTTP boundary. Tests run the real command line against a local fake provider server with scripted streaming responses, in a temporary working folder. Everything inside that boundary is real, including Pi's provider code, the session runner, the tools and the record.
- Because the fake provider receives real HTTP requests, tests compare the bytes it received with the request rebuilt from the session record. This is the same check the product makes, proven from outside.
- The fake server speaks both providers' wire formats, and the core scenarios run against each.
- Covered through that seam: a plain reply; a tool call with approval and with denial; a retry after a provider error; an interrupted turn; missing usage; cost and warning output; credential absence from the record; a cache-stable prefix across turns.
- A short manual check against the real Copilot service, the real Anthropic API and the real Codex backend closes the milestone, and answers the open facts listed below. It is not automated, since it spends real credits.
- There is no prior art in this repo; these tests set the pattern.

## Out of Scope

- Any UI, the inspector view and the context usage report (milestone two).
- Handoffs, memory and improvement proposals.
- Chief and workers, and model routing rules.
- Skills, modes (including plan mode) and the spec-driven flow.
- Extensions, MCP and the tool lookup.
- The SQLite index and search across sessions.
- Subscription logins other than Copilot and Codex (ChatGPT sign-in), and API-key providers other than Anthropic.
- macOS and Linux support beyond whatever works by accident.

## Further Notes

Open facts this milestone must settle:

- Whether Copilot's responses include token usage, including cached tokens. If not, cost is counted locally and marked as such. **Settled 2026-12-08 (ticket 13):** yes on chat completions (`gpt-4.1`): usage and `cached_tokens` are reported, and a second turn read 7,424 tokens from cache. The Anthropic-messages and responses wires on Copilot are not yet confirmed, because no model on that wire was usable on the test account.
- Whether Pi's provider packages run cleanly on Bun on Windows. If not, the fallback is to run the core on Node, or to write the Copilot provider ourselves.
- **Milestone closed 2026-12-08** with two items deferred: the manual run against the Anthropic API, and comparing `qm`'s cost totals with each provider's billing page. Ticket 13 records both.
