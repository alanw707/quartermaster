## Summary

```text
Copilot model ID → bundled flat rates → credits + USD
```

Adds Claude Sonnet 5, Claude Sonnet 5.5 and GPT-5.4 nano from [GitHub’s pricing table](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing). Draft until ID spellings are checked against a Copilot model listing; no work-account access was used. Long-context tiers are left out rather than priced at the default rate. They need per-request input counts, not aggregated turn totals.

## Evidence

- **Before:** No bundled rows for these IDs. **After:** Three tests verify credits per million tokens, cache rates, and USD conversion metadata.
- Typecheck and 37 affected tests passed.

## Merge Danger

**Door:** Two-way; static catalog rows only.

**Blast Radius:** Pricing for these IDs. Local overrides and recorded turns are unchanged.
