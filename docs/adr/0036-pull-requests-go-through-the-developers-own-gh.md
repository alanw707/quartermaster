# Pull requests go through the developer's own `gh`

A session's work should be able to end in a pull request, and its failing checks come back to the session, without leaving the app.

## Decisions

- **The GitHub CLI speaks to GitHub.** It has the developer's sign-in, company hosts and forks already. Quartermaster asks for no token and holds none. Without `gh`, or without a sign-in, it says what to run.
- **Git commits and pushes, on a click.** Only the ticked files are committed (`git commit --only`), so what else is changed or staged stays as it is. The files the session changed are ticked, from its record; the developer's are listed and are not. A push is never forced.
- **Refused while a turn runs in the checkout,** since a commit would hold half of its work.
- **Each finished step is kept.** A refused commit goes back to the branch it was on. After a failed push, trying again goes on from the commit.
- **A fix is a message.** "Fix" sends the failed checks' names and the end of their logs as the developer's own message, so the record shows what the model was told. The model is asked to leave its changes uncommitted: pushing stays a click.
- **GitHub is asked only about a branch that was pushed,** and then only while the session is on screen.

## Consequences

- The commit runs the repository's hooks as the developer, outside the sandbox (ADR-0035).
- A commit moves HEAD, so the checks' verdict on it is stale until they run again (ADR-0022).
- A log is text from outside. It is fenced and called output, which lowers the risk of the model obeying it and does not remove it.
- Merging, reviews and comments stay on GitHub. Other hosts have no such tool here yet.
