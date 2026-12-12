# 07: Old tool outputs are masked

**What to build:** spec section 7, and ADR-0020 first.

**Blocked by:** 02

**Status:** ready-for-human (the ADR needs the developer's agreement before code)

- [ ] ADR-0020 agreed.
- [ ] Past 60% of the context limit, results older than the newest ten tool calls go as one-line references, in one batch; the next request reuses the cache.
- [ ] `context_masked` is recorded before the request; the rebuild check passes for every request after a batch.
- [ ] Replay: tokens saved on the fixture, and the cache breaks counted.
