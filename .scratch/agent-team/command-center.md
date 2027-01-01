# Spec: The command center (0.6.0)

First release of the [agent team plan](plan.md). The agents it uses are in the [agents spec](spec.md).

See it: [prototype](command-center-prototype.html). Open the file in a browser; all work in it is made up. Where the two differ, this spec is right.

Labels: ready-for-agent

## Problem Statement

Today a developer manages sessions: picks one, reads its stream of tool calls, opens its workers, and works out what needs an answer. The more runs at once, the busier it gets. The developer wants to say what they need and hear back what matters.

## Solution

You talk to one Quartermaster. It turns what you say into jobs, gives each to an agent, and tells you three things: it's done, it needs a decision, or something went wrong. Everything underneath is still there, two clicks down.

**Three levels:**

| Level | You see | Where |
| --- | --- | --- |
| 1. Command center | The conversation, the jobs and their state | The start screen |
| 2. Job | What it did, what changed, what was checked and **not** checked, time and tokens | Click a job |
| 3. Every step | Each command with its output and each change | "See every step". This is today's session view |

## The screen

| Part | Shows | Comes from |
| --- | --- | --- |
| **Core** | A wireframe globe with the state in one sentence. One light in orbit for each job | The same job list as the panels |
| **Conversation** | What you said, its answers, and one open question at a time | The lead's session |
| **Agents** | Each job: title, step, state | Worker events |
| **Live feed** | What changed and when: started, needs you, stuck, done | The same events |
| **Tokens today** | Used so far, against your daily budget if you set one | `turn_usage` records |
| **Models** | Which are in use, and by how many jobs | Worker events |
| **Focus** | Hides the panels. Remembered | |

Nothing else. No processor dials, weather or calendar: a panel must show something Quartermaster knows and a developer acts on.

**State is never only a colour.** Cyan is working, amber needs you, red is stuck, green is done, and each also has words and an icon.

| Core | When |
| --- | --- |
| Slow and dim | Nothing to do |
| Ripples | You are typing, or it is speaking |
| Fast | It is thinking |
| Turning, lights moving | Jobs are running |
| Amber points | It needs an answer |
| Red points, layers slipping | A job is stuck |
| A wave from top to bottom | A job finished |

When several are true, the order is: thinking, listening, needs you, stuck, working. The sentence always counts what needs you, whatever the core is doing.

## User Stories

1. As a developer, I want to say what I need in one place, so that I don't manage sessions.
2. As a developer, I want several requests in one message to become separate jobs that run side by side.
3. As a developer, I want to keep talking while jobs run.
4. As a developer, I want to be interrupted only for a decision or a problem, one question at a time.
5. As a developer, I want to see at a glance what is running, waiting, stuck and done.
6. As a developer, I want to open any job and see what it did, and below that every command, so that hiding the detail never means losing it.
7. As a developer, I want to be told what was not checked, so that "done" is honest.
8. As a developer, I want to approve changes from the conversation, so that I don't have to hunt for them.
9. As a developer, I want to correct or stop one job without disturbing the others.
10. As a developer, I want it to stay smooth on a weak computer, and to work by keyboard and with a screen reader.
11. As a developer, I want small questions answered directly, so that I don't pay for an agent I don't need.
12. As a developer, I want to get to my sessions and settings as before.

## Implementation Decisions

**The lead**
- The command center's conversation is a session with its own mode, `lead`, fixed when it starts (ADR-0006). It gets read and search tools, `delegate`, and a way to ask you. It gets no edit, write or shell. Even a one-line fix goes to an agent, a fast one.
- One conversation per project in this release, with a project picker. The panels show jobs from every project, and a job from another project says which. One conversation across projects needs work in several repositories, which is 0.8.0.
- A long conversation continues through Handoffs, as sessions do today. The screen shows the linked sessions as one thread. Each request stays small; only the view is long.

**Jobs in the background**
- Today workers go to the background only when the developer steers, and all jobs of a call report together (`src/runner.ts`, `steerableDelegate`, `trackGroup`). In `lead` mode they start in the background, and each job reports as soon as it ends.
- While jobs run the lead makes no model request. A report wakes it. Reports that arrive within a few seconds, or while it is answering, are read together.
- Closing the window does to jobs what it does to sessions today. After a restart an unfinished job is shown as stopped, with a way to carry on, and never as running.

**What a job tells you**
- `delegate` gets `title`, a few plain words, and `steps`, up to five short phrases. Both are optional in an ordinary session.
- An agent marks a step as it begins. That is a field on a tool it already has, or a very small tool, and is measured against the token budget before it is chosen. With no steps, the job shows its latest activity in words, as the Workers view does today.
- An agent's report ends with "Not checked", as it does with "Open questions" today. Quartermaster adds what it knows itself: checks that didn't run or failed.

**What reaches you**
- A finished job is one short message: the outcome, then anything not checked. Waiting questions come from the jobs, permission prompts and budgets, and go through one queue.
- One question is open at a time. It stays last in the conversation until it is answered or its job ends. Choosing another waiting job brings its question forward. The sentence says how many wait.
- Never hidden, in any mode: a question, a permission prompt, a failure, unaccepted changes, and a budget that was reached. In Focus the sentence and the conversation still carry them.
- Accepting changes works as now: nothing reaches your folder without your yes. The conversation offers Accept, Look first and Discard.

**Drawing**
- The panels, the sentence and the core all read one derived state, in one module, so they can't disagree. It uses the live events that exist. No polling, no Git call per row and no model request.
- The core is small WebGL code of our own, loaded with the view. No 3D library: the globe is points and lines, which a library would draw with the same shader and several hundred extra kilobytes.
- At most 30 frames a second. It stops when hidden or minimised, and draws one still picture under reduced motion, without WebGL, or when it has lowered its detail twice and is still slow. The page works the same without it.
- The prototype's two web fonts are bundled if their licences allow it, since the app makes no outside requests for its looks. Otherwise the app's own font is used.
- Its styles are a file of its own, loaded with the view, so `ui/style.css` stays under its 175,000 bytes. The new file has its own limit, 40,000.
- The command center is dark. The views below it follow your theme.

**Getting there and back**
- It is the start screen for a new install. An existing user is offered it once, and can set either as the start screen.
- Today's sessions, tabs and left panel stay as they are, under **Sessions**. We decide about removing anything after a week of real use.

## Token rules

- Opening, refreshing or watching the command center costs nothing.
- Titles and steps are written once, when the job is given. Progress is never written by a model for display.
- A question about what is running, waiting or spent is answered from the records on screen where the words are plain enough. Otherwise the lead answers, with a short status in its context and not the jobs' transcripts.
- The lead gets each report, never the transcript. It can look further when it must.
- **Measured before release:** the same work through the command center and through an ordinary session. The lead's own overhead is shown beside each agent's figures (ticket 12).

## Testing Decisions

- Test what a developer sees and what a model is sent, with fake providers, as in `test/delegate.test.ts` and `test/workers.test.ts`.
- The derived state is a pure function with a test for each state and each mix of them.
- Crowded data: 12 jobs in 4 projects, long names, 3 waiting questions, 2 failures, a conversation of 500 messages.
- After each ticket: `bun run typecheck` and `bun run test:affected`.
- **The maintainer's own score decides.** Under 8 of 10, it isn't the start screen for anybody by default.

## Out of Scope

- Reviewing and sending work back: 0.7.0.
- One conversation across projects, and writing in several repositories: 0.8.0.
- Memory, schedules, triggers and other bots: 0.9.0.
- Talking to it by microphone: 0.9.0, if at all. Most browser speech recognition sends audio to a company, so it needs its own decision.
- Themes for the core. One look, done well.

## Tickets

| # | Ticket | Blocked by |
| --- | --- | --- |
| [13](issues/13-command-center-screen.md) | The command center, over what already runs | – |
| [14](issues/14-the-core.md) | The core | 13 |
| [15](issues/15-jobs-in-the-background.md) | A lead whose jobs run in the background | – |
| [16](issues/16-words-into-jobs.md) | Your words become jobs | 02, 15 |
| [17](issues/17-one-question-at-a-time.md) | One question at a time | 13, 15 |
| [18](issues/18-open-a-job.md) | Open a job, then every step | 13 |
| [19](issues/19-finish-from-the-conversation.md) | Accept, correct or stop from the conversation | 17, 18 |
| [20](issues/20-command-center-proof.md) | Proof and docs for 0.6.0 | 02, 03, 12 to 19 |
| [21](issues/21-spoken-replies.md) | Spoken replies | 13 |

From the agents spec, this release also has 01 (built), 02, 03 and 12.

**Order:** bring `main` into the branch, then 02, 03 and 15. Those three show whether delegation works and pays, before the screen is built on it. 13 can go alongside, since it needs none of them. 21 is the one to drop.
