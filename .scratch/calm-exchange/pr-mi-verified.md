## Summary

```text
User enables memory.integrity → automatic use requires:
  scoped, live note → reviewed revision → current evidence → no conflict
  otherwise → withhold, explain in Memory, allow explicit inspection under existing lifecycle rules

Handoff → goal from the developer, distinguish reports from evidence
```

[Feature plan](docs/memory-integrity.md) and [project workflow](.quartermaster/workflows/memory-integrity.md). Run `/workflow memory-integrity` from this repository for plan, implementation and challenge stages with developer gates. User-only setting, off by default. Verify binds a file revision to its path locally; approval alone cannot opt a note in. Integrity mode leaves proposals pending and omits retrospective memory lists.

## Evidence

- **Before:** A pinned guess could enter startup automatically, even when stale or conflicting. **After:** Tests reject forged dates, copied receipts, same-size changes, missing evidence and a conflict added between messages. Browser coverage verifies explicit review and expiry-only edits without automatic approval.
- **Before:** Generated recall or check text could become the fallback goal. **After:** A regression test preserves the typed workflow request; built-in drafting guidance and the fallback template distinguish historical claims from successful operations. Prompt overrides, edited starts and existing session records remain intact.
- Typecheck, 142 focused tests, a clean affected run (1,252 passed, 0 failed across 151 files) and all six CI shards passed.

## Merge Danger

**Door:** two-way

Disable the setting and start a fresh session to restore warning-only retrieval. No migration or automatic deletion. Historical prompts are not retroactively changed.

**Blast Radius:** Memory

Integrity mode adds local file reads on recall, not a session-history scan. Receipts are not authentication against processes able to change the user's home. New sessions use revised built-in Handoff guidance regardless of the opt-in. No merge, deployment or desktop restart requested.
