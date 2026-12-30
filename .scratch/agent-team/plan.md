# Agent team: plan

2026-12-29, against `main` at 0.5.61 (0b85159). Status: proposal, nothing built.

The first release now has a [spec](spec.md) and tickets. The [retro](retro-2026-12-29.md) says what the review changed. Where the two differ, the spec is right. After review, sending a finished worker back moved forward to 0.6.0, retrying on a stronger model moved to 0.7.0, reviewers read check results instead of running checks, and clean-up waits until accepted work is committed or 7 days old.

## The goal

You describe a problem, possibly across several repositories. A lead agent splits it, gives each part to an agent suited to it on a model suited to it, keeps track, gets the result checked, and tidies up after itself.

## Where we are

Workers today are copies of the chief with a different first message.

| Area | Today | Source |
| --- | --- | --- |
| Prompt | Same system prompt and persona. Only the brief's frame differs | `prompts/WORKER.md` |
| Tools | The chief's set without `delegate`. Read or write is the only choice | ADR-0023, `src/runner.ts` |
| Web search | Not offered to read-only workers, so a researcher can't search the web | `src/runner.ts`, `canSearch` |
| Model | The chief's own, unless it names another or you set up `models.roles` | `src/workers/delegate.ts` |
| Waiting | One `delegate` call returns when all its jobs have reported. A desktop message from you lets the chief carry on meanwhile | ADR-0023, `src/runner.ts` |
| Talking | Workers can't message each other, or ask the chief anything mid-job | ADR-0023 |
| Reuse | A worker ends when it reports. Follow-up work means a new worker | `runJob` |
| Clean-up | Records and worktrees stay until you act | ADR-0023 |
| Several repositories | A person opens a session in each and confirms each hand-over | `docs/delegation.md` |

A worker that is given no model runs on the chief's, which is often the dearest one, even for a read-only job that needs it least.

Codex list prices in our price table, USD per million tokens:

| Model | Input | Output |
| --- | --- | --- |
| gpt-6.3-astra | 8.00 | 40.00 |
| gpt-6.2-sol | 2.00 | 10.00 |
| gpt-6.1-terra | 1.00 | 5.00 |
| gpt-6-luna | 0.10 | 0.50 |

Mixing models already worked once. On 18 December an astra chief with a sol and a luna worker made the same change as a single astra session for **$0.18 instead of $0.43**, but took **302 s instead of 215 s** (including accepting the changes). That is one run, so a hint and not proof.

**Worth keeping:** a record per worker, a worktree per writer, checks run by Quartermaster and not claimed by the model, budgets across the whole tree, accept and discard, and recoverable Trash. Several of the tools below lack these.

## What others do

| | Profiles | Model per agent | Agents talk to each other | Lead kept from doing the work | Clean-up |
| --- | --- | --- | --- | --- | --- |
| Claude Code | Markdown files, project and user | Yes, plus effort | Yes, in agent teams (experimental) | No setting found, only a prompt | Idle ones can be resumed or stopped |
| Codex | TOML files, project and user | Yes, plus effort | Not documented | Not documented | You ask it to close threads |
| OpenCode | Markdown files, project and user | Yes | Not documented | Possible through permissions | Not documented |
| Roo Code | Modes | Not covered on the page read | No | **Yes: no files, no commands** | Not documented |
| Orca | Uses other tools' agents | Yes, plus effort | Yes, a mailbox | Not found | Sleep, plus clean-up rules (off by default) |

Cursor also has custom agents with a model and a read-only flag. That comes from a search summary; its docs page didn't load.

### Taking from Orca

Orca (Stably AI, MIT licence) runs other companies' command-line agents side by side, each in its own worktree. Its orchestration is still marked experimental.

| Orca idea | Use it? |
| --- | --- |
| Task and attempt are separate things, so a retry keeps its history | Yes |
| Lead ends its turn and is woken when a worker reports, asks or stops | Yes |
| A progress note that doesn't wake the lead, and a question that does | Yes |
| "Finished with bad news" differs from "could not finish" | Yes |
| Repeated failures trip a breaker instead of retrying for ever | Yes |
| Silence is not proof that an agent died | Yes |
| Follow-up work goes to an agent that is already running | Yes |
| Sleeping workspaces and clean-up rules | Yes, but safe and on by default |
| Workers starting workers, four deep | No. Hard to follow and to budget |
| Running any command-line agent in a terminal | Later. We would lose our records, permissions and budgets for it |

Quartermaster can already mix Codex, Copilot and the Anthropic API in one team, so most of the "different providers" benefit is available without the last row.

### What the evidence warns about

- **More agents is not always better.** Across 260 set-ups, teams ranged from 81% better than one agent on work that splits well to 70% worse on step-by-step work ([Scaling Agent Systems](https://arxiv.org/abs/2512.08296)).
- **Free-form swarms do badly.** Cognition calls them "mostly a distraction" and favours a manager with workers, with many agents thinking but only one writing ([post](https://cognition.com/blog/multi-agents-working)).
- **About a third of labelled failures are agents misunderstanding each other**, and about a quarter are weak checking ([MAST](https://arxiv.org/abs/2503.13657)).
- **A reviewer who hasn't seen the author's reasoning finds more** (Cognition, about their own product).
- **It costs more.** Anthropic saw about 15 times the tokens of a chat, and said most coding splits less well than research ([post](https://www.anthropic.com/engineering/multi-agent-research-system)).

So the design is **a led team, not a swarm**. Agents can talk, but the lead owns the plan.

## The design

### 1. Agent profiles

A profile is a Markdown file: settings on top, instructions below. Yours live in `~/.quartermaster/agents/`, a project's in `.quartermaster/agents/`, and a file with a built-in's name replaces it.

```markdown
---
# saved as researcher.md
description: Finds facts on the web and in docs. Use for libraries, APIs and options.
tools: read, grep, find, web_search
access: read
strength: standard        # fast | standard | strong
effort: medium
# model: codex/gpt-6.2-sol   (to pin one)
timeLimitMinutes: 20
---
Prefer primary sources. Give a link for every claim, and say what you could not confirm.
```

Built-in team, ten specialists (full list in the [spec](spec.md)):

| Profile | Can change files | Strength | On Codex today |
| --- | --- | --- | --- |
| Explorer | No | Fast | gpt-6-luna |
| Researcher | No, but searches the web | Standard | gpt-6.2-sol |
| Architect | No | Strong | gpt-6.3-astra |
| Developer | Own worktree | Standard | gpt-6.2-sol |
| Debugger | Own worktree | Strong | gpt-6.3-astra |
| Tester | Own worktree | Standard | gpt-6.2-sol |
| Code reviewer | No | Strong | gpt-6.3-astra |
| Security reviewer | No | Strong | gpt-6.3-astra |
| Performance reviewer | No | Strong | gpt-6.3-astra |
| Editor | Own worktree | Fast | gpt-6-luna |

- Tools are limited by Quartermaster, not just by instructions.
- A project's profile can't raise permissions or send code to a provider you haven't approved. Cloned repositories must not gain that power.
- Settings gets an **Agents** page: list, edit, duplicate, reset, and which model each would use right now.

### 2. Picking the model

A profile asks for a **strength**, not a model name, so it keeps working when models change or you use another provider.

1. Take the models your signed-in accounts offer. Drop any an account has disabled.
2. Keep the providers you allow. The default is the lead's own provider only, because another one means your code goes to another company.
3. Match the strength, using a table shipped with Quartermaster. A model missing from the table is never picked automatically.
4. Drop those whose context is too small. Then take the first one left: the table lists each strength's models in order of preference, newest first when they are otherwise equal.
5. For a Reviewer, prefer a different model from the author's.
6. If the work fails its checks, retry once, one strength higher.

A model you pin always wins. The worker's record says which model was picked and why, and the existing `workers.allowedModels` and budgets still apply.

### 3. The lead

**Team mode**, chosen when a session starts. The lead gets: read and search, the task board, start, message and stop agents, and ask you. It gets no edit, write or shell.

- Broad searching goes to an Explorer, so the lead's own context stays free for the plan.
- An ordinary session stays as it is and can still delegate. A small fix shouldn't need a team.
- Before splitting work the lead must say why it splits. Step-by-step work goes to one agent.
- Every change gets checks and a Reviewer before it is offered to you.

### 4. Working together

- **Task board:** each task has an owner, a repository, what it waits for, how it is judged, and its attempts. The lead writes it, agents update their own tasks.
- **Lead doesn't sit waiting:** it starts agents, ends its turn, and is woken by a report, a question, a blocker or a stall.
- **Messages:** an agent can message a teammate or the lead by name, such as "what does the new endpoint return?". Messages arrive between steps, are all recorded, and the lead can see them.
- **Limits on talk:** an agent can't give another one work, change the plan or approve anything. Each task has a message limit, so two agents can't chat for ever.
- **Stalls:** the same failure repeating, or no progress for a while, makes the lead step in: one nudge, one retry on a stronger model, then it asks you.

### 5. Reuse and tidying up

| State | Meaning | In the sidebar |
| --- | --- | --- |
| Working | Has a task | Shown under the lead |
| Parked | Reported, can take a follow-up. Uses no tokens or running process | One "3 finished" line |
| Retired | No longer needed. Record kept | Hidden, in the team's history |
| Trash | Old and retired | In Trash, can be restored |

- **Reuse** a parked agent for related work, if it has the same profile and repository and less than half its context used. Otherwise start fresh. Reviewers always start fresh.
- **Retire** all agents when the lead's task is done.
- **Move to Trash** after 14 days, adjustable, can be turned off. It is never deleted for good automatically.
- **Worktrees** are removed automatically only when the work was accepted in full or nothing changed. Unaccepted work is never removed; you see "2 changes to review".

### 6. Several repositories

- A **workspace** names the repositories that belong together. You approve the list once.
- Each task names its repository. A writer gets a worktree there and follows that repository's own instructions and checks.
- Review is grouped by repository, with the order to accept them in, such as the API before the app that calls it.
- Accepting across repositories can't be one all-or-nothing step, so the screen says plainly what has been accepted and what hasn't.

### 7. Learning

Record how each profile and model did: checks passed first time, retries, review findings, cost and time. The existing retrospective can then **propose** a change, such as "Explorer on luna needed a retry in 6 of 10 jobs, try terra". You accept or decline. It never rewrites its own instructions silently.

### 8. A lasting lead

Several products now have a "bot": a named teammate that stays, remembers and works on a schedule, and gives the actual jobs to short-lived workers. For us that is the lead, not the specialists.

**Names.** You talk to **Quartermaster**. Its specialists are the **crew**, and each one is still an *agent*. We don't call them bots: in other products a bot is the lasting teammate, which would mislead here.

| Product | Borrow | Leave |
| --- | --- | --- |
| Grok Bot | One main contact, one owner for each step | All bots sharing one computer and its sign-ins |
| Orca bots | A lasting bot on top, short-lived workers in worktrees below. Memory as plain files | Two dozen templates |
| OpenAI Dots | An activity view that shows what needs you. Read-only background research | Memory you can't see or edit |
| Claude Duet, Muse | One thread that never resets. Memory you can edit | A computer in the cloud |

- **One conversation per project**, covering all of its repositories. Behind it are ordinary sessions linked by Handoffs, so records, costs and the Inspector keep working.
- **Memory** is the existing memory files: you can read, edit and remove each one.
- **Home** shows Needs you, Working and Done, in that order. See the [mockup](home-mockup.html).
- **Schedules and triggers**, such as every morning or when a check fails on GitHub. They run while the PC is awake. A missed one runs once when it wakes, not once for each time it missed.
- **Looking around** is read-only. It suggests work and never starts it.
- **Off until you turn them on:** schedules and looking around, each with its own token budget. They use quota while nobody is watching.
- What arrives from outside, such as an issue, a web page or a failed check, is information and never an instruction.

**Token rules.** Being token efficient is what Quartermaster is for, so a lasting lead has to earn every request:

- **Home costs nothing.** It is built from the records already on disk. Opening or refreshing it never calls a model.
- **Nothing waits on a model.** While agents work, the lead makes no requests. It is woken by a report, a question or a stall, and reports that arrive together are read together.
- **Check before asking.** A schedule or trigger first runs a plain command, such as asking GitHub whether anything failed. No news means no model request.
- **"One conversation" is what you see, not what is sent.** Handoffs keep each request small, and older parts are looked up only when needed.
- **Memory is searched, not pasted in.** Only pinned notes go with every request.
- **Small jobs don't get a team.** The lead does them in one session, on a fast model where that is enough.
- **Results are short.** An agent sends its findings and where the evidence is, and the full text stays on disk.

**Not doing:** a cloud computer, avatars, several lasting bots, or bots chatting in groups.

## Releases

Each one is useful on its own.

| Release | What you get | Done when |
| --- | --- | --- |
| **0.6.0 Right agent, right model, no leftovers** | Profiles, the ten built-in specialists, the Agents page, model picking, web search for the Researcher, review and send-back, finished workers folded away, clean-up rules | A mixed job runs with four profiles on at least two models. A limited tool is really refused. No unaccepted work is ever removed |
| **0.7.0 A lead that leads** | First: Team mode, waking the lead, questions to the lead, stall handling, automatic review. Then: task board and messages between agents | Two agents settle an API question between them. A stalled one is noticed and replaced. The lead changes no file |
| **0.8.0 Several repositories** | Workspaces, tasks per repository, grouped review | One request changes an API and its client in two repositories, each checked |
| **0.9.0 A lasting lead** | One conversation per project, Home, editable memory, schedules, triggers and suggestions | After a week of real use, everything that needed you was on Home, nothing started without your yes, and scheduled work stayed inside its budget. Opening Home and a check with no news each made zero model requests |
| **0.10.0 It learns** | Results per profile and model, proposals | A proposal shows its numbers and applies only after your yes |

**Before Team mode becomes a default anywhere**, compare it with a single agent on the same tasks: success, cost and time, several runs each. This uses paid model quota, so ask first. If a single agent wins on small work, Team mode stays something you choose.

## Decisions I made, change any

1. A led team, not a free swarm.
2. Lead-only is a mode, not every session.
3. One level: workers can't start workers.
4. Other providers are off until you allow them.
5. Clean-up is on by default, goes to Trash after 14 days, and never touches unaccepted work.
6. No outside command-line agents (Claude Code, OpenCode) until 0.10.0 is out.
7. The lasting lead comes after several repositories, because its conversation covers all of them.
8. The specialists are agents and together the crew. Quartermaster is the lead.

## What this changes in our records

- ADR-0023: a worker may take follow-ups and send messages. One level stays.
- ADR-0026: roles become profiles. Existing `models.roles` settings keep working.
- ADR-0006 stays: an agent's tools are fixed when it starts, which is why Team mode is chosen at the start.

## Biggest risks

- **Cost.** More agents can use far more tokens. Budgets cover the whole team, and the lead must justify splitting.
- **The strength table goes out of date.** It ships with each release and you can override it.
- **A busier screen.** You've scored that down before. The team gets one line in the chat, with details in Workers.
- **Noise.** A lead that checks in too often gets ignored, a problem other products admit to. It speaks up only when something needs you, and everything else waits on Home.
- **Message loops.** Limited per task and visible to the lead.

## Sources

- Lasting bots: [Grok Bots](https://docs.grok.com/bots), [Orca bots](https://orca.dev/docs/bots), [OpenAI Dots](https://openai.com/index/introducing-dots/), [comparison](https://aimultiple.com/always-on-agents). Duet and Muse come from the comparison only, not their own pages.

- Claude Code: [subagents](https://code.claude.com/docs/en/sub-agents), [agent teams](https://code.claude.com/docs/en/agent-teams)
- [Codex subagents](https://developers.openai.com/codex/subagents), [OpenCode agents](https://opencode.ai/docs/agents/), [Roo Code orchestrator](https://roocodeinc.github.io/Roo-Code/features/boomerang-tasks)
- Orca: [repository](https://github.com/stablyai/orca), [orchestration](https://orca.dev/docs/cli/orchestration), [worktrees](https://orca.dev/docs/model/worktrees)
- The Scaling paper was read as its abstract only. Anthropic's and Cognition's figures are about their own products. Orca's full orchestration guide ships inside its app and was not read.
