# Memory Integrity: feature plan and operating guide

A remembered conclusion is a lead, not authority. A developer can confirm a useful note; that does not make it true forever. Current files, check results and explicit instructions take precedence.

## Using it

In General settings search **Memory Integrity** and enable it in your user file (`memory.integrity`). It is off by default for compatibility. Open Memory, inspect the source and referenced files, then use **Verify** on notes you want eligible for automatic use. **Approve** alone is not verification. Edit the expiry date for temporary advice. Start a fresh session to rebuild its system prompt. Disable the setting to return to warning-only recall. No migration is needed.

### Reviewing a retrospective

In **Proposals**, check the source session, proposed rationale and diff. File references are checked automatically, including after edits. Matching hashes mean the files have not changed, not that the proposed lesson is true. **Accept & Verify** saves and locally verifies the displayed revision in one step. **Accept only** saves without granting automatic use under Memory Integrity. Reject writes nothing. Conflicts, expiry or changed evidence prevent one-click verification. If a receipt could not be saved, verify the saved note in Memory rather than accepting it twice.

Run `/workflow memory-integrity` in a new session in this repository to plan a change, implement it and challenge it. The project workflow uses the configured typecheck and developer gates; the affected suite is an explicit review step.

## Design and acceptance criteria

1. **Control writes.** [Retrospectives](../extensions/retro/index.ts) can submit [proposals](../src/proposals.ts). With integrity enabled, leave auto-apply proposals for review. A local Verify action binds the exact saved file to its path in the user's Quartermaster home. A copied `verified` date, a pin or an accepted proposal alone cannot grant this status. Verify rejects changes since the displayed version. No note body is copied into the receipt.
2. **Control automatic reads.** [Memory files](../src/memory/files.ts) remain authoritative; [the index](../src/memory/index.ts) already scopes user and project entries and excludes expired, retired and superseded files. Apply the same policy to startup descriptions, pinned bodies and [message recall](../src/memory/session.ts). Require a matching local receipt, current file bytes, approval, verification, no unresolved conflict and no [staleness](../src/memory/provenance.ts) (over 30 days or changed evidence). Unavailable checks withhold the note. Manual search and get retain warnings; the Memory view explains exclusions. Never delete files because of age.
3. **Preserve uncertainty across sessions.** [Model drafting and rule fallback](../src/handoff.ts) share the six-section contract. Ask for evidence and unresolved hypotheses separately. The fallback must not take a recall note as the goal or certify the assistant's reply. Keep original and developer-edited starts distinct, preserve prompt overrides and treat retrieved Handoffs as historical context, not verification.
4. **Challenge the result.** Use synthetic records and fake-provider requests. Try forged dates, pinning, same-size edits, expired and conflicting memories, changed source files, custom templates and context overflow. Check that record replay still reproduces prior requests.

## Boundaries

This is a local review policy, not authentication. Someone able to write the user home can also change the setting or receipts. Existing prompts, prior conversation and edited Handoffs are not retroactively scrubbed. A review cannot prove an assertion or detect all semantic contradictions. Branch-specific scope, inferred confidence scores, automatic category-specific expiry and full revision history are follow-ups; use project notes, explicit expiry, source links and supersession today.

Integrity mode checks the content of in-scope memory files to find incoming conflicts before automatic recall. This trades additional local I/O for freshness; it does not rescan session logs on every turn. A missing memory directory is normal. An unreadable directory or file prevents automatic use rather than silently discarding potential conflicts.
