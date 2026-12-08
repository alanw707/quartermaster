# 01: Walking skeleton: one streamed reply, recorded

**What to build:** A developer adds an Anthropic API key, starts a session in the current folder with a chosen provider and model, types a message and sees the reply stream. The session writes an append-only session record on the local machine. The test pattern for the whole milestone is set here: the real `qm` command line runs against a local fake provider server in a temporary folder. This ticket also settles whether Pi's provider layer and agent loop run cleanly on Bun on Windows.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Covers stories:** 5, 6, 23, 32, 40, 42

- [ ] The project builds and its tests run with Bun on Windows.
- [ ] A command stores an Anthropic API key in a local credential store, outside any session record.
- [ ] `qm run` takes a provider and a model, starts a session in the current folder, and accepts typed messages over several turns.
- [ ] The reply is printed as it streams, not after it completes.
- [ ] Each session writes one append-only JSONL session record under a local folder; every event is written before the harness acts on it.
- [ ] A fake provider server exists that speaks the Anthropic wire format with scripted streaming responses, and a test drives the real command line against it and asserts on printed output and on the session record.
- [ ] The outcome of the Pi-on-Bun-on-Windows check is written under a `## Comments` heading in this file. If it fails, stop and raise it before working around it (the spec names the fallbacks).
