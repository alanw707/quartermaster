# 08: The Inspector names why the cache missed

**What to build:** spec section 9, reusing `prefixChange` (`src/warnings.ts`).

**Blocked by:** 01

**Status:** done

- [x] A model switch, a tool definition change, an edited message and an idle gap each produce the right cause in the Inspector and `GET /requests/:n`.

## Notes

- `cacheMissCause` (`src/inspect.ts`) gives `cache.cause = { against, what, part?, idleMs?, text }` on `GET /requests/:n`, and the Inspector's cache line ends with `text`.
- The request compared with is the nearest earlier answered one, as `cacheMiss` judges it.
- A model switch and an idle gap are tested through real sessions; a tool definition change and an edited message on request bodies (`test/cache-miss-cause.test.ts`), since a session's tools are fixed (ADR-0006) and nothing edits a sent message until masking (ticket 07).
- A `context_masked` batch is not named yet: ticket 07 adds the event.
