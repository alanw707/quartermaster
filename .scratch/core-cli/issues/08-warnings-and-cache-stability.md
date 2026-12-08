# 08: Cost and context warnings; a cache-stable request prefix

**What to build:** The developer is warned when a single turn costs more than a threshold they set and when the context passes a share of the window they set. The start of each request stays byte-identical from turn to turn so the provider's prompt cache is used, and a turn that got no cache benefit is pointed out.

**Blocked by:** 07

**Status:** done

**Covers stories:** 20, 21, 34, 35

- [x] A configurable per-turn cost threshold prints a warning when a turn exceeds it. The session carries on; there is no hard stop.
- [x] A configurable context share prints a warning when the context passes it.
- [x] Both thresholds have sensible defaults and can be set in a config file.
- [x] Across the turns of a session, each request begins with the exact bytes of the request before it, up to the point where new content is added. A test proves this from the bytes the fake provider received.
- [x] Cache markers are placed so that the stable prefix is cached where the provider needs them.
- [x] A turn after the first whose cached-read count is zero prints a notice that it got no cache benefit.

## Comments

**2026-12-08, done.** The logic is in `src/warnings.ts`; the tests are in `test/warnings.test.ts`. Notes for later tickets:

- **Config file.** `<QM_HOME>/config.json`, the first general config file. Thresholds sit under `warnings`: `{ "warnings": { "turnCost": { "USD": 0.5 }, "contextShare": 0.8 } }`. Those values are the defaults. `turnCost` holds one amount per cost unit, so Copilot credits (ticket 10) get their own entry. A unit with no entry never warns; `"turnCost": {}` turns the cost warning off. `contextShare` is a fraction from 0 (exclusive) to 1; `null` turns it off. Keys left out keep their defaults. A file that is not valid JSON, or a threshold of the wrong kind, stops `qm run` before the record is created, with an error naming the file. Like ticket 07's price-table error, this is an uncaught error, not yet a tidy `qm:` line. There are no command-line flags for the thresholds.
- **Printed text.** After the four usage lines, on stderr, one line for each warning that applies, in this order:
  - `warning: turn 2 cost $0.015000 (anthropic, USD), over the per-turn threshold of $0.01`
  - `warning: turn 2 context is 101,000 of 200,000 tokens (50.5%), past the 50% threshold. Time to wrap up this session.`
  - `notice: turn 3 got no cache benefit (0 cached-read tokens). ` followed by either `The request prefix changed at <where>, which discards the cache from there on.` or `The request prefix was unchanged, so the cache may have expired or the prefix may be shorter than the model will cache.`
  Both thresholds warn only when strictly exceeded. Each warning repeats on every turn that is over, not just the first.
- **No-cache notice rules.** It fires on a turn after the first that got a response (`requests > 0`) with `tokens.cacheRead === 0`. A turn with any locally counted response gets no notice, since there are no provider figures to judge by. `<where>` comes from comparing each request with the one before it (`prefixChange` in `src/warnings.ts`), in the provider's cache order: the model, the tool definitions, the system prompt, then each earlier message with its cache marker taken off. Only the "unchanged" case is driven by a test. Nothing in the CLI can change the prefix mid-session today, which is the point.
- **Record.** A new event type, `warning`, is appended after the turn's `turn_usage`, one per printed line: `{ kind: "turn_cost", turn, text, cost, threshold }`, `{ kind: "context_share", turn, text, context, threshold }`, `{ kind: "no_cache", turn, text, prefixChange: string | null }`. `text` is the printed line. The `turn_usage` event and the four usage lines are unchanged. The fake provider's default usage has no cached-read tokens, so **any test session of two or more turns now gets a `warning` event from turn 2 on**. Tests that list every event type must filter `warning` out, as `test/session.test.ts` now does.
- **Cache-stable prefix: what "byte-identical" means here.** Pi serialises the body as `model, messages, max_tokens, stream, system, tools`, so the raw JSON text of request N+1 cannot literally start with the text of request N. The test checks the property the provider's cache depends on instead. Everything except `messages` (model, settings, `system`, `tools`) is byte-identical across requests. Every earlier message is sent again byte for byte. The one exception is the previous newest message, which differs only by the `cache_control` marker that Pi moves to the newest message. The marker is not content, and it has to move for the conversation to be cached.
- **The fix this needed.** Pi sends a user message whose content is a string as a bare string, but as a one-part text array while it carries the marker. That changed the earlier message's bytes on the next request. The runner now sends user text as `content: [{ type: "text", text }]`, so the form never changes. As a result, the Pi-level `user_message` event's `message.content` is now an array of text parts, not a string. In `src/requests.ts`, `liftCacheMarks` no longer turns a marked one-part text message back into a string, because that would now store each user message twice. `restoreCacheMarks` still reads `textAsPart`, so older records rebuild.
- **Cache markers.** Pi already places them where Anthropic needs them: on the last tool definition, on the system prompt's text block, and on the last content part of the newest message. That is three of the four allowed, and the test asserts all three on every request. Since the provider caches tools, then system, then messages, the marker on the newest message caches the whole prefix. The marker on the newest user message also covers a tool-result message. The retention is Pi's default 5-minute `ephemeral`; `PI_CACHE_RETENTION=long` would ask for 1 hour, and the cost table does not price 1-hour writes (see ticket 07).
- Ticket 10 (Copilot) must check whether Copilot honours or needs markers at all. The no-cache notice depends on Copilot reporting cached-read tokens. If it reports none, every turn after the first will show the notice, unless that turn is counted locally.
