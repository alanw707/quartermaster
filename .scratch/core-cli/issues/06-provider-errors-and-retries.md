# 06: Provider errors and retries, recorded

**What to build:** When the provider rejects a request or cannot be reached, the developer gets a clear message that says whether retrying makes sense. Failed and retried requests are written to the session record alongside successful ones, so the record shows everything that went over the wire.

**Blocked by:** 02

**Status:** ready-for-agent

**Covers stories:** 25, 36

- [ ] A rejected request (bad key, unknown model, context too long) prints the provider's reason in plain words and does not retry.
- [ ] A passing failure (rate limit, server error, dropped connection) is retried a small configurable number of times, with each attempt announced.
- [ ] An unreachable provider prints a message that names the host and says that the request was not sent.
- [ ] Every attempt, failed or not, is its own request event in the session record with its own hash, and each can be reprinted and verified.
- [ ] A request that exceeds the model's context window fails with a message that says so; nothing is compacted (ADR-0002).
- [ ] Tests cover a retry that then succeeds, a rejection, and an unreachable server.
