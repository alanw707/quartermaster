# 03: Read tool and the tool loop

**What to build:** The agent can read files in the session's folder. This brings in the tool loop: the model asks for a tool, the harness runs it, records the result and sends it back. The tool definitions sent to the model are the small fixed set for the session (ADR-0006), and large tool output is capped before it reaches the model.

**Blocked by:** 01

**Status:** ready-for-agent

**Covers stories:** 7, 15, 33

- [ ] When the model calls the read tool, the file's content is returned to it and the turn continues to a final reply.
- [ ] The tool call and its result are written to the session record before the next request is sent.
- [ ] The tool definitions in every request of a session are the same fixed set: read, write, edit, shell. Tools not yet built in this ticket return a clear "not available" result.
- [ ] Tool output above a configurable cap is cut before it reaches the model, and the model is told that it was cut and by how much.
- [ ] Reading a missing file returns an error result to the model and does not end the session.
- [ ] Tests cover a read call, a capped output and a missing file through the fake provider.
