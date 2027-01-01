# Web search is the provider's, in a request of its own

See [ADR-0039](0039-specialist-agents.md) for specialist tool restrictions, including web search.

A session could not look anything up on the web, short of a shell command against a guessed address. `web_search` lets the model ask one question and get an answer with the pages it came from.

## Decisions

- **The session's own provider searches.** Anthropic and Codex each have a server-side search tool, reached with the login the session already has, so there is no search key to get and no further company sent the query by us. Copilot's endpoints have none: a Copilot session is not sent the tool, and a session switched to Copilot is told so when it calls it.
- **A tool of ours, not the provider's in the conversation's requests.** The call makes one small request with only the query in it, the provider's search switched on and no other tools. Putting the provider's tool in the conversation's own requests was rejected: the provider would search unasked, Pi drops the search items so they could not be sent back, and page text would enter the context uncut.
- **That request is a request like any other** (ADR-0003): recorded whole before it is sent, admitted by the budgets, counted in the turn's tokens and cost, retried and shown in the Inspector. Its `request` event carries `purpose: "web_search"`, and its reply is a `web_search` event, never an `assistant_message`. What reads the record as a conversation (the rebuild check, replay, the context figures, cache misses, savings) passes over requests with a `purpose`.
- **Asked about, as a command is.** A query can carry something private off the machine, so it is not `read_only`: `ask` and `allow-edits` prompt with the query shown, and an always-allow rule for `web_search` covers later ones. A read-only worker, which may ask nothing, is not sent it.
- **Sources come from the wire**, the pages the response cites or found, http and https only, not from the model's text alone. An answer for which the provider reported no search says so.

## Consequences

- Page text reaches a model, though a separate request with no tools: what a page says can mislead the answer but cannot call a tool itself. The answer is still text from the web, and the tool's description says to treat it so.
- Anthropic bills each search on top of tokens. The price tables have no such charge, so a cost and a money budget count a search's tokens but not that fee. One call makes at most five searches.
- A new session's tool definitions grow by one. A continued session keeps the tools it recorded (ADR-0006). `tools.web_search: false` leaves it out.
