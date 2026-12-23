# Runs are planned by talking

Goals, workers and workflows were set up in forms: stages, briefs, criteria, access, checks and limits, to be filled in before anything was known about the work. The developer knows what they want; what the run needs is mostly in the project, or a question away.

## Decisions

- **A pick marks the next message.** Choosing Goal, Delegate or a workflow puts a tag on the message box. The developer says what they want in their own words, or sends it empty.
- **The model asks.** It is told to look at the project first, to ask only for what it cannot find out and would change the plan, at most three questions at once, each with the answer it would choose.
- **The plan is data in the reply,** one fenced `qm-plan` block. It needs no tool, so the tool set and its cached prompt stay as they are, and every provider can write it. The record holds it as part of the reply.
- **Only Start runs it.** The app shows the block as a card: what will be done, by whom, with which checks, approvals and limits. The engine checks the plan as it checked the forms'. A block is text a model wrote, perhaps after reading text from outside, so it never starts on its own.
- **Talking changes it.** A new block replaces the card before it, and only the latest can be started.
- **A plan that cannot run says why,** and is asked for again with a press.
- **What was typed is what the conversation shows.** The instructions sent with it are in the Inspector.
- **Saving keeps the steps, not the request,** which is asked for each time.

## Consequences

- Setting up costs at least one request to the model. `/goal`, `goal:` and `/workflow <name> <request>` still start at once.
- Stage models, skills, retries, file limits and run limits have no controls. They are asked for in words.
- How good the questions are depends on the model.
- A paused run's limits are still raised in Progress.
