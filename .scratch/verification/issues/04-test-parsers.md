# 04: Per-test results

**What to build:** `format: bun | tap | junit` parsers naming failing tests; the verdict per test.

**Blocked by:** 02

**Covers stories:** 4, 6

**Status:** done (2026-12-11): pure `bun`/`tap`/`junit` parsers (`src/checks/parsers.ts`), `check_run.tests`, the verdict per test (`CheckVerdict.tests`, `knownFailures` naming `check:test`), failing test names in `checks_ended` and the notice; ADR-0022, GLOSSARY Verdict
