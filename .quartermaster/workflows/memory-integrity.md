---
description: Plan, implement and challenge changes to memory and Handoff integrity
---
Use disposable homes and project fixtures. Keep personal memories and existing session records untouched.

## plan
gate: approval

Read docs/memory-integrity.md. Trace the proposed change from its writer to the next session's actual prompt. Record the trust boundary, compatibility impact and a falsifiable test for every new behavior. Submit the plan for review.

## implement
checks: typecheck

Implement the approved change. Cover automatic injection and explicit inspection separately. Exercise both model and rule-built Handoffs when changing carry-over. Show a regression test that distinguishes old from new behavior.

## challenge
checks: typecheck
gate: approval

Try to bypass the policy with stale files, conflicting notes, copied metadata and replay. Run bun run test:affected and the targeted integration tests. Report results, unresolved risks and rollback instructions. Keep hypotheses separate from verified results in the Handoff.
