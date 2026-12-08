# 08: Cost and context warnings; a cache-stable request prefix

**What to build:** The developer is warned when a single turn costs more than a threshold they set and when the context passes a share of the window they set. The start of each request stays byte-identical from turn to turn so the provider's prompt cache is used, and a turn that got no cache benefit is pointed out.

**Blocked by:** 07

**Status:** ready-for-agent

**Covers stories:** 20, 21, 34, 35

- [ ] A configurable per-turn cost threshold prints a warning when a turn exceeds it. The session carries on; there is no hard stop.
- [ ] A configurable context share prints a warning when the context passes it.
- [ ] Both thresholds have sensible defaults and can be set in a config file.
- [ ] Across the turns of a session, each request begins with the exact bytes of the request before it, up to the point where new content is added. A test proves this from the bytes the fake provider received.
- [ ] Cache markers are placed so that the stable prefix is cached where the provider needs them.
- [ ] A turn after the first whose cached-read count is zero prints a notice that it got no cache benefit.
