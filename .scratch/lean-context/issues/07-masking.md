# 07: Old tool outputs are masked

**What to build:** spec section 7, and ADR-0020 first.

**Blocked by:** 02

**Status:** done

- [x] ADR-0020 agreed (2026-12-11).
- [x] Past the threshold (`masking.contextShare`, by default three quarters of the handoff share, not 60%), results older than the newest ten tool calls go as one-line references, in one batch; the next request reuses the cache.
- [x] `context_masked` is recorded before the request; the rebuild check passes for every request after a batch.
- [x] Replay: tokens saved on the fixture, and the cache breaks counted.

## Notes

- `src/context/masking.ts` holds the decision (`chooseBatch`), the line (`maskText`) and the masks a record has in force (`masksInForce`); the runner, the rebuild check and replay all use it.
- Settings: `masking.on` (false), `masking.contextShare` (null: follows the handoff share), `masking.keep` (10).
- A batch must save at least 5% of the context limit.
- "The next request reuses the cache" is the provider's doing and is not tested against the fake; the test asserts the later request sends the same masked prefix.
- Not built: a line in the chat panel when a batch runs.
