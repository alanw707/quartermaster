# Spec: Agents (0.6.0 and 0.7.0)

The agents behind [the command center](command-center.md), part of the [agent team plan](plan.md). Written against `main` at 0.5.61 (0b85159).

Split on 2026-12-31: tickets 01, 02, 03 and 12 are in 0.6.0 with the command center. 04 to 07 and 09 to 11 are in 0.7.0.

Labels: ready-for-agent

## Problem Statement

Every worker is a copy of its chief: same persona, same tools, and the chief's model unless told otherwise. A security review, a web search and a small wording fix all get the same agent. Read-only jobs run on the chief's model, often the most expensive one. Finished workers and their worktrees then stay until somebody removes them.

## Solution

- **Specialist agents.** Ten built-in agents, each with only the tools and skills its job needs. All optional: turn off any of them, or all.
- **Yours to change.** A profile is a Markdown file. Edit a built-in, build on one, or add your own, for yourself or for a project. Extensions can add agents too.
- **A model that suits the job.** A profile asks for a strength. Quartermaster picks the model from what your accounts offer and records why.
- **Review, fix, accept.** A reviewer can read another worker's unaccepted changes and check results, and the author can then be sent back to fix them.
- **Proof that it pays.** The Agents page and `qm agents` show what each agent cost, how its work turned out, and an honest estimate of what it saved.
- **Tidying up.** Safe worktrees are removed, and old workers move to Trash. Unaccepted work is never removed.

## The built-in agents

| Name | Use it for | Access | Strength |
| --- | --- | --- | --- |
| `explorer` | Finding things in the code and explaining how they work | read | fast |
| `researcher` | Facts from the web and docs: libraries, APIs, options | read, web search | standard |
| `architect` | Design, boundaries, trade-offs, and splitting work into jobs | read | strong |
| `developer` | Building a feature or change with its tests | write | standard |
| `debugger` | Reproducing a fault, finding its cause, fixing it | write | strong |
| `tester` | Missing tests, edge cases, flaky tests | write | standard |
| `code-reviewer` | Bugs, broken requirements and maintainability in a change | read | strong |
| `security-reviewer` | Untrusted input, secrets, permissions, injection, dependencies | read | strong |
| `performance-reviewer` | Slow paths, needless work, memory growth | read | strong |
| `editor` | Docs, wording and small mechanical edits | write | fast |

| Name | Tools it starts with |
| --- | --- |
| `explorer` | read, grep, find, ls |
| `researcher` | read, grep, find, ls, web_search |
| `architect` | read, grep, find, ls, definition, references |
| `developer` | read, write, edit, shell, grep, find, ls, tasks, definition, references, diagnostics, rename |
| `debugger` | read, write, edit, shell, grep, find, ls, tasks, definition, references, diagnostics |
| `tester` | read, write, edit, shell, grep, find, ls, diagnostics |
| the three reviewers | read, grep, find, ls, shell |
| `editor` | read, write, edit, grep, find, ls |

Every built-in says `skills: none`. The chief can hand one over with a job, and a developer can add one to an agent for good.

**Why limit them.** Tool descriptions go out with every request. In this repository a read-only worker is sent 15 tools today, about 1,730 tokens, three of which it is refused if it uses them. The explorer's four are about 355, a reviewer's six (`job` comes with `shell`) about 590. Measured from the definitions at four characters a token. Cached text costs less, so the saving in money is smaller.

Effort follows strength: low for fast, medium for standard, high for strong, or the nearest level the model has.

**Telling them apart.** `explorer` says what is there, `architect` says what should be. `developer` builds, `debugger` starts from a fault with an unknown cause, `tester` changes tests and not the product. `code-reviewer` is the usual reviewer; the security and performance ones are added when a change touches those things.

The three reviewers share one base and differ in what they look for. That is also the pattern for a developer's own reviewer, such as accessibility or database migrations.

## A profile file

```markdown
---
description: Reviews database migrations for locks and data loss
extends: code-reviewer
tools: +diagnostics
skills: postgres-style, migration-rules
loadSkills: postgres-style
strength: strong
---
Check every migration for table locks, missing back-fills and a way back.
```

| Setting | Meaning | Left out |
| --- | --- | --- |
| `description` | One line. The chief reads it to choose | Required, unless `extends` gives one |
| `extends` | Another agent to build on. Its settings are the defaults, and its instructions come first | Stands alone |
| `tools` | The only tools it gets, by name, comma-separated. `+name` and `-name` change the list it starts from instead. `all` lifts the limit | All a worker of its access gets |
| `access` | `read` or `write`. A job gets this unless it asks for less; it can't ask for more | `read` |
| `strength` | `fast`, `standard` or `strong` | `standard` |
| `model` | `provider/model`, to pin one. It beats the chief's choice | Picked by strength |
| `effort` | A thinking level | Follows strength |
| `skills` | The only skills it is told about, written the same way as `tools`. `none` for no skills. It reads one when it needs it | All of yours, as today |
| `loadSkills` | Skills whose instructions are included from the start. Costs tokens on every request, so for the one it always needs | None |
| `timeLimitMinutes`, `tokenLimit` | Defaults for its jobs | 30 minutes, no token limit |

The file's name is the agent's name.

| Place | For |
| --- | --- |
| `.quartermaster/agents/<name>.md` | A project. Can be committed |
| `~/.quartermaster/agents/<name>.md` | You, in every project |
| `api.registerAgent(...)` | An extension |
| Built in | Everybody |

The first place that has the name wins. This is the order prompt files already use (ADR-0012), with extensions just above the built-ins.

`extends` looks only in the file's own place and those below it. So a cloned project can replace an agent for that project, but can't change what your own agents are built on.

## User Stories

1. As a developer, I want jobs to go to agents suited to them, so that a security review isn't done by a generalist.
2. As a developer, I want each agent held to its tools, so that a reviewer can't edit what it reviews.
3. As a developer, I want to change a built-in agent without copying all of it, so that I still get improvements to it.
4. As a developer, I want to add my own agents for a project and share them with it, so that the team uses the same ones.
5. As an extension author, I want to add agents, so that an extension can bring its own specialist.
6. As a developer, I want simple jobs on cheap models and hard ones on strong models, so that I don't pay top price for a file search.
7. As a developer, I want to see which model was picked and why, and to pin one, so that the choice is never a mystery.
8. As a developer, I want code sent only to providers I allowed, so that a profile or cloned project can't change where it goes.
9. As a developer, I want a worker's changes reviewed before I accept them.
10. As a developer, I want to see and edit agents in Settings, so that I don't have to know the file format.
11. As a developer, I want a calm left panel without workers in it, so that I see at once where to go and what needs me.
12. As a developer, I want the agent that wrote a change to fix it after a review, so that I don't accept known faults or pay for the job twice.
13. As a developer, I want leftovers cleaned up without ever losing work I haven't accepted, or the cost and report of work I have.
14. As a developer, I want each agent told only about the skills its job needs, so that it stays on its job and I don't pay for the rest.
15. As a developer, I want to turn off any agent, or all of them, and get today's workers back, so that agents are my choice.
16. As a developer, I want to see what each agent costs, how its work turns out and what it saves, so that I keep the ones that help.

## Implementation Decisions

**Profiles**
- One module, `src/agents/profiles.ts`, finds, checks and resolves profiles. Everything else asks it for a resolved profile. It reuses `parseFrontmatter`, whose values are plain text, so lists are comma-separated.
- Built-ins are files in `prompts/agents/`, read the same way as a developer's own.
- `extends` may chain. A loop, a missing base, an unknown setting or a wrong value is a problem in words naming the file. That agent is left out with a notice; the session still starts.
- A file may extend its own name, which means the one it replaces: `~/.quartermaster/agents/code-reviewer.md` with `extends: code-reviewer` adds to the built-in.
- The profile's instructions take the persona's place in the worker's system prompt. A custom `SYSTEM.md` has no persona (`sessionPrompts`), so there they are added after it. `SYSTEM.md` and the project's instruction files stay. The brief stays the first message (`WORKER.md`).
- Profiles are resolved once, from the chief's folder when it starts, and the resolved profile is handed to the worker. A worktree starts from HEAD, so it may lack an uncommitted profile. A continued chief whose agent is gone refuses that job and says so.
- The worker's `session_start.agent` records name, source, hash and the resolved tool list. A continued worker keeps what it recorded (ADR-0006).

**Delegating**
- A job may name an `agent`. It is never required: a job without one runs as a worker does today, with every tool of its access and all your skills.
- A job may also hand over skills by name in `skills`, from those the chief itself is told about. They are added to the agent's list for that job. A job can't add tools.
- `readJobs`, the schema and `plan-draft.ts` all turn a missing `access` into `read` today. With an agent, missing means the profile's. A missing time limit must also stay missing until the profile's default is applied.
- Plans made by talking (Delegate, workflows and goals; `src/plan-draft.ts`, `src/plan-run.ts`) can name an agent for each job, and the plan card shows it.
- A job's `access` can't go beyond its profile's. That refuses the call before any worker starts, as a wrong model does now.
- `agent` lists each name with a few words on when to use it. `prompts/tools/delegate.md` says how to choose: do small or step-by-step work yourself, pick the narrowest agent that fits, leave `agent` out when none does, and add a security or performance review only when the change calls for it.
- An agent whose built-in was replaced is marked, with where it came from.
- Every request pays for this text: the definitions are at 5,964 characters of a 6,000 budget (`test/tool-budget.test.ts`). For the built-ins and the choosing rules it is raised on purpose to 6,700, and the TypeScript one from 8,150 to 8,800. The sizes pinned per interface in that test change with it. A developer's own agents may add at most 1,000 more in total: descriptions are cut to 80 characters, then dropped, then agents that still don't fit are left out with a notice.
- `agents.enabled` (default on) turns the whole feature off. The `agent` parameter and its rules then leave the definitions, which are back at their old size. `agents.off` hides agents by name, so an unused one costs nothing. Both apply to new sessions. A worker already started keeps what it recorded.

**Tools**
- `tools` filters the worker's set when it starts: built-in, code, browser, web, extension and lookup tools alike. A tool not allowed is neither sent nor reachable through `use_tool`. The recorded list also filters tools that an extension lists later (`registerToolSource`), in a new and a continued session.
- Some tools belong together: `shell` brings `job`, which follows its long commands. `read`, `write` and `edit` are the operations allowed on `file` when `tools.interface` is `file`. `tool_search` and `use_tool` come along when something allowed is behind them.
- A read-only worker may search the web when its profile names `web_search`. Offering it isn't enough: read jobs refuse whatever would ask (`src/runner.ts`, `checkPermission`). This one call is decided at the chief's permission level, and asks through the chief when that level asks. The refusal of writes for read jobs stays as it is.
- A name in `tools` that is a real tool but absent here, such as `definition` in a folder without TypeScript, is skipped silently. An unknown name is a notice.
- A profile never raises the permission level.
- `.quartermaster/agents` joins the protected project paths (`PROTECTED_PROJECT_FILES`, `src/permissions.ts`), so an agent can't rewrite future agents unasked under `allow-edits`.

**Skills**
- `skills` filters the list in the worker's system prompt. A skill outside it is not listed, and its folder is not opened to the worker's file tools. One stored inside the project is still an ordinary file there: this is about focus and cost, not secrecy.
- `+name` and `-name` start from what `extends` gives, or from all when there is nothing to extend. Mixing them with plain names is a problem in words.
- Skills you turned off stay off. Your always-on skills are included for every agent, as you asked for them everywhere, unless its profile drops one with `-name` or says `none`.
- Ticket 01 built `skills` as "always included". That meaning moves to `loadSkills`. Nothing has been released with the old one.
- A project's profile may load only skills on the user's always-on list, as project settings already may (issue #101). Others are named in a notice and not loaded. It may list any.

**Models**
- Strengths are a data file shipped with Quartermaster: for each provider, an ordered list of models per strength. `agents.strengths` in the settings overrides it.
- Order of choice: the profile's pinned `model`, the job's `model`, `models.pin`, a mapped `models.roles` entry with the agent's name, then strength. The old suggested roles `explore`, `implement` and `review` count for `explorer`, `developer` and `code-reviewer`.
- Picking by strength takes the first listed model that the account offers, `workers.allowedModels` permits, and whose known context limit is at least twice the estimated first request. A model with an unknown limit passes. If none is left it uses the chief's own model and says so, or refuses the job when `workers.allowedModels` rules that out too.
- **One provider check on the final choice, however it was made**, fallbacks included. Allowed: the chief's provider, those in `agents.providers`, and any the user named in their own profiles, roles, pin or fallbacks. What a project names is never enough, and a project may only narrow `workers.allowedModels`. Today the chief may name any signed-in provider, so this is stricter, and the refusal says which setting allows it.
- `agents.providers`, `agents.strengths` and `agents.off` are the user's only.
- An agent that needs web search is never put on a provider that can't search (Copilot today). With no other provider allowed, the job is refused with that reason.
- When an agent uses a dearer model than the session's, the plan card and the Workers view show it.
- A reviewer of another worker's change prefers a different model from the author's, when its strength lists one.

**Review and follow-up**
- A reviewer's profile, extensions, skills, prompts and instruction files come from the chief's folder. Only its file and shell tools point at the worktree. Otherwise the change under review could load its own code or tell the reviewer to approve it. `Session` has one `cwd` for both today, so this needs a separate folder for its set-up.
- Diffs, check output and web findings reach an agent labelled as untrusted data. The researcher is told never to put file contents or secrets in a query.
- "The same chief" includes the sessions it was handed off from, for reviews and follow-ups alike.
- A job can name a finished worker of the same chief in `worker` to carry on, in the same session and worktree, with its profile and model. It keeps one record. A later report has its own `delegate` call.

**Does it pay?**
- Everything comes from records Quartermaster already writes, plus a few sizes. No model is asked, and nothing leaves the computer.
- Three kinds of number, never mixed. **Measured:** jobs, tokens, cost, time, how each job ended, whether its changes were accepted, sent back or discarded, and refused tool calls. **Estimated:** what was not sent, and what the same tokens would have cost on the chief's model. **Unknown:** whether the chief alone would have been cheaper. Only the comparison in ticket 11 can answer that, and the screen says so.
- The estimate subtracts what agents add: the agent list in each of the chief's requests, and the loaded skills. It can be negative, and is then shown as extra.
- Usage covers one session, and these figures only mean something over many. So they sit on the Agents page, beside the switch that turns an agent off, and in `qm agents`.
- An agent's figures are set beside those of workers started without one. With fewer than 10 finished jobs on either side it says there is too little to compare.
- Different agents get different work, so this shows a trend and is not proof. The page says that once.
- Nothing is turned off automatically. Proposing changes from these numbers is 0.10.0.

**Clean-up**
- A worktree is removed only when nothing in it would be lost. The rules are in ticket 09.
- `worker_accepted` doesn't hold enough to prove that nothing would be lost: a binary file that was skipped looks the same as one already up to date. From now on it also records the worker's revision, its HEAD and why a file was skipped.
- Moving a worker to Trash first records what cost, budget and review screens read from its record. The details are in ticket 10.
- Settings: `workers.cleanWorktrees` (default on), `workers.trashAfterDays` (default 14, `null` for never). Both are the user's only.

## Testing Decisions

- Test what a developer or model sees: the request a worker sends, what a refused call returns, the record, the sidebar's words. Fake providers, as in `test/delegate.test.ts` and `test/workers.test.ts`.
- Clean-up tests use real Git repositories and assert what is still on disk. Each rule that keeps a worktree has its own test.
- Project limits go beside `test/settings-project-trust.test.ts`.
- UI tests use realistic data: many finished workers, long names, several running at once.
- **Is it better?** Ticket 11 compares a single session, workers without agents and workers with them on the same tasks. The pass line is set beforehand: no fewer tasks passing their checks than today's workers, at least 30% cheaper, and no unaccepted work lost. If a built-in agent doesn't earn its place there, it ships turned off.
- After each ticket: `bun run typecheck` and `bun run test:affected`. Built CSS stays under 175,000 bytes.

## Out of Scope

- The lead, its conversation and waking it: [the command center](command-center.md).
- The task board and messages between agents: later in 0.7.0, with their own tickets.
- Retrying a failed job automatically on a stronger model: later in 0.7.0. The chief sees the failure and can name a model.
- Writing in several repositories from one session: 0.8.0.
- Bots with a mission, personality and memory: 0.9.0.
- Proposing or making changes to agents from their results: 0.10.0. This release only shows the results.
- Workers starting workers, and outside command-line agents.

## Tickets

| # | Ticket | Release | Blocked by |
| --- | --- | --- | --- |
| [01](issues/01-one-profile.md) | One profile, start to finish | 0.6.0, built | – |
| [02](issues/02-specialists-and-tools.md) | The ten specialists, held to their tools | 0.6.0 | 01 |
| [03](issues/03-model-by-strength.md) | Model picked by strength | 0.6.0 | 01 |
| [04](issues/04-review-a-worker.md) | Review another worker's changes | 0.7.0 | 02, 03 |
| [05](issues/05-follow-up.md) | Send a finished worker back | 0.7.0 | 01 |
| [06](issues/06-plans-name-agents.md) | Plans name an agent for each job | 0.7.0 | 01, 03 |
| [07](issues/07-agents-in-settings.md) | Agents in Settings | 0.7.0 | 02, 03, 12 |
| [08](issues/08-calmer-left-panel.md) | A calmer left panel | Released in 0.5.63 | – |
| [09](issues/09-worktree-clean-up.md) | Safe worktree clean-up | 0.7.0 | 04, 05 |
| [10](issues/10-old-workers-to-trash.md) | Old workers move to Trash | 0.7.0 | 09 |
| [11](issues/11-proof-and-docs.md) | Proof and docs for 0.7.0 | 0.7.0 | all |
| [12](issues/12-do-agents-pay.md) | See whether agents pay off | 0.6.0 | 02, 03 |

Ticket 10 is the one to leave for a later release if this one needs to be smaller. The sidebar is already clear and 09 frees the disk, while 10 touches cost, budgets and history for little visible gain.
