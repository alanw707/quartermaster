# 01: Walking skeleton: one streamed reply, recorded

**What to build:** A developer adds an Anthropic API key, starts a session in the current folder with a chosen provider and model, types a message and sees the reply stream. The session writes an append-only session record on the local machine. The test pattern for the whole milestone is set here: the real `qm` command line runs against a local fake provider server in a temporary folder. This ticket also settles whether Pi's provider layer and agent loop run cleanly on Bun on Windows.

**Blocked by:** None (can start immediately)

**Status:** done

**Covers stories:** 5, 6, 23, 32, 40, 42

- [x] The project builds and its tests run with Bun on Windows.
- [x] A command stores an Anthropic API key in a local credential store, outside any session record.
- [x] `qm run` takes a provider and a model, starts a session in the current folder, and accepts typed messages over several turns.
- [x] The reply is printed as it streams, not after it completes.
- [x] Each session writes one append-only JSONL session record under a local folder; every event is written before the harness acts on it.
- [x] A fake provider server exists that speaks the Anthropic wire format with scripted streaming responses, and a test drives the real command line against it and asserts on printed output and on the session record.
- [x] The outcome of the Pi-on-Bun-on-Windows check is written under a `## Comments` heading in this file. If it fails, stop and raise it before working around it (the spec names the fallbacks).

## Comments

**2026-12-08, Pi on Bun on Windows: works.** `@mariozechner/pi-ai` and `@mariozechner/pi-agent-core` 0.73.1 install and run cleanly under Bun 1.4.5 on Windows 11. The real command line streams a reply from the fake provider through Pi's Anthropic provider and agent loop, and all six tests pass. Neither fallback in the spec is needed. Not yet checked: the compiled executable (ticket 12) and the real Anthropic service (ticket 13).

Notes for later tickets:

- Pi 0.73.1's model list ends at `claude-opus-4-7`. Unknown model ids are passed through with a 200,000-token context limit and no price; ticket 07 needs its own price and limit table for them.
- The provider SDK's built-in retries are set to zero, so no request is sent that the session record does not see. Ticket 06 adds recorded retries.
- The credential store is a plain JSON file under the Quartermaster home folder. It is not encrypted.
- Session ids are a UTC start time plus a six-character random suffix, for example `20261208-143052-a1b2c3`.
