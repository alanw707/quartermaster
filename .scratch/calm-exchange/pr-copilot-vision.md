## Summary

Copilot model listing → advertised vision capability → accept or refuse a Chat image. An absent or malformed flag keeps the existing fallback. Records preserve original images and explain the exact payload sent after a capability change.

## Evidence

- **Before:** Both MAI fixtures rejected images despite advertising vision; a text-only continuation and grouped screenshot payload exposed verification gaps.
- **After:** Isolated fake-provider tests verify the image bytes and vision header, refusal when disabled, and byte and message reconstruction across screenshot and continuation. No work account was used.

## Merge Danger

**Door:** Two-way. **Blast Radius:** Copilot request inputs and message verification. Recorded request bytes remain authoritative.
