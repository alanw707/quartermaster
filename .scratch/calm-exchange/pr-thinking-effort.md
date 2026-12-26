## Summary

```text
Chat composer → effective effort → label + border tint
                idle: editable when supported
                busy or fixed: read-only
Keyboard focus → separate accent outline
```

## Evidence

- **Before:** The effort disappeared during a held reply, and an Off-only model could inherit a misleading label in the first patch. **After:** The browser tests verify `High` remains visible while busy and an Off-only model stays `Off` before and during a reply.
- Browser coverage also checks the rendered effort tint and the independent focus outline.

## Merge Danger

**Door:** Two-way. No session migration or model/request changes.

**Blast Radius:** Composer. Display and focus styling only; effort switching remains between turns.
