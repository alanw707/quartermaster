# A suggested next message is a request of its own

After a reply the developer often sends something short and predictable ("yes, merge it"). The app offers it in the empty message box, as Claude Code does.

## Decisions

- **A small request to the session's own model**, holding the end of the developer's last message and of the reply, and nothing else, with as little thinking as the model allows. Sending the whole conversation was rejected for its cost, and a fixed cheaper model because the login may not have it.
- **Asked for by the page**, after a turn that ended well, when the page is visible and the box is empty. A session nobody watches, a worker and the command line never ask. Two pages of one session share one suggestion.
- **Never in the way.** It is dropped when the developer writes or a turn starts, and the next turn stops one still being asked for. Nothing is sent unless the developer takes it with Tab and presses Enter.
- **Recorded and paid for like any request** (ADR-0003, ADR-0031): its `request` carries `purpose: "suggestion"`, its reply is a `suggestion` event, and its cost is a `turn_usage` with `aside: "suggestion"`, which totals and budgets count and the turn count does not.
- **On by default**, off with `desktop.suggestions: false`, which only the user's own settings can hold.

## Consequences

- Each reply seen in the app costs a little more. A reached budget stops suggestions as it does any request.
- The suggestion is the model's guess, made partly from text the session read. It is shown and never acted on, one line of at most 160 characters, and never a slash command.
