## Summary

Stacked on #83. Review against `feat/output-intelligence`; retarget to main once #83 lands.

```text
compact tool calls → expand locally → normal permission, checkpoint and edit checks
new required failure → optional one-turn effort boost → selected baseline
eval trials + worker records → cost and output per verified task → regression gate
```

Both `tools.interface=compact` and `adaptiveThinking=true` are opt-in. Compact mode adds snapshot references for numbered reads, status-only task updates and a concise worker prompt. See [usage and benchmark instructions](docs/output-efficiency.md).

## Evidence

- **Before:** 1,486 tool argument characters in a scripted long-line edit.
  **After:** 104 characters, same file and passing checks (3/3 in each arm). A stale LF snapshot was refused on a CRLF checkout. Identical fake-provider usage correctly **failed** the savings gate. No paid-model savings claim.
- **Before:** Overlapping text could replace the wrong occurrence. **After:** rejected by execution and recovery. Tests cover ordinary approval, denial, stale references, task history, worker costs and a single correction turn.
- **Before:** Chief-only evaluation totals could hide worker output. **After:** 30 chief + 80 worker = 110 recorded output tokens. Adversarial fixtures reject duplicate or missing evidence, substituted models and cheaper failures.
- Local typecheck and affected tests run in batches, with targeted reruns after review fixes.

## Merge Danger

**Door:** two-way

Keep the new modes disabled until real workloads are benchmarked. The newer gate requires fresh captures. Older builds do not understand compact tool schemas or the new settings.

**Blast Radius:** Harness

Overlapping matches are now refused for exact edits too. Adaptive effort can cost more. Eval totals include started workers; mixed or incomplete evidence cannot establish savings. No merge or release requested.