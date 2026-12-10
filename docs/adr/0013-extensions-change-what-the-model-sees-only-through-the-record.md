# Extensions change what the model sees only by appending to the record

An extension may add to what the model sees, but only through operations that write an event to the session record before anything is sent:

- **Tools:** registered when the session starts, before `session_start`, so they join the fixed tool set (ADR-0006).
- **System prompt:** extensions add nothing to it per turn. What the system prompt carries is resolved once at start and recorded with its sources (ADR-0012).
- **Messages:** an extension sends one with `sendMessage`. It is appended as a recorded `user_message` marked `by` the extension, and nothing earlier is ever rewritten or removed.
- **Typed input:** an extension may transform the developer's text before it is recorded. The record keeps both `typed` and the text sent, with `changedBy`.
- **Tool calls:** an extension may block one, recorded as a `permission` decision with `how: "extension"`. It may not change the call's arguments.
- **Tool results:** an extension may change one before it is recorded, with `changedBy`.
- **Dialog answers:** recorded as `dialog` events.

The runner keeps `convertToLlm` an identity and offers no hook on the message list, the system prompt or the request body.

ADR-0003 already makes every request verifiable: the bytes sent are captured and hashed. But verification alone cannot tell whether the record *explains* a request. A hook that rewrote the messages before each request would still verify, yet the conversation rebuilt from the record would no longer be what the model saw. A continued session would then send something different, and the Inspector would show changes with no cause. So the rule is stronger than verification: **each request's messages, rebuilt from the recorded message events alone, equal the messages sent, one by one**, and a check of exactly that runs in the tests and in `qm request`.

## Considered Options

- **Pi's hooks as they are**, which include `context`, `context_with_system`, a per-turn `before_agent_start` system prompt, `message_end` and `before_provider_request`. Rejected: requests would still verify but would no longer follow from the record, and rewriting earlier messages discards the prompt cache.
- **Allow a recorded mid-session system-prompt change.** Rejected: it discards the cache for little gain, since an appended message says the same thing.
- **Let `tool_call` handlers change arguments.** Rejected: the record would hold arguments the model never asked for, or hide the ones it did.

## Consequences

- **Extensions Pi has that don't port:** an extension that needs to rewrite history (custom compaction, pruning old tool results) cannot be written. That follows from ADR-0002 anyway.
- **Plan mode:** Pi's version toggles the active tools; here, the equivalent restriction is a blocked call plus a recorded message.
- **Labelling:** every part of a request that an extension, a skill or memory put there is labelled with its source in the Inspector and the Exchange.
- **New record fields:**
  - on `user_message`: `by`, `typed`, `changedBy`, `delivery`, `skill`;
  - on `tool_result`: `changedBy`;
  - on `permission`: `how: "extension"`;
  - new events: `dialog`, `improvement_proposal` and `proposal_decision`.
