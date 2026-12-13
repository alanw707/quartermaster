# 02: Opt-in fallbacks

**What to build:** Typed rate-limit errors, the fallback list, recorded switches; the 429 test.

**Blocked by:** 01

**Covers stories:** 2, 3

**Status:** done (2026-12-12): `RateLimited`/`Overloaded` (src/retry.ts), `models.fallbacks`, the runner's fallback within the turn recorded as `model_changed { reason: fallback }`, shown as a quiet line; `test/fallback.test.ts`.
