## Summary

```text
Copilot MAI Code 2 / Flash → GitHub’s published rates → AI Credits + USD
2027-05-17 (UTC) → published successor rates for new turns
```

Source: [GitHub’s Copilot model pricing and promotional footnotes](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing). No runtime lookup or change to recorded turns.

## Evidence

- **Before:** Neither MAI model resolved to a price. **After:** Tests verify both models’ complete rates before and on the cutoff.
- Typecheck, 37 focused tests, and 67 affected tests passed.

## Merge Danger

**Door:** Two-way; no migration.

**Blast Radius:** Pricing. The two MAI models gain rates; local override rows still take precedence.
