# Lead routing on Astra 6.3

2026-12-31. The 20 written requests and expected decisions in [routing-cases.json](routing-cases.json) were fixed before running. Each case ran the source CLI with the Quartermaster bot, isolated provider settings, a fresh synthetic project and only Codex Astra 6.3. A temporary copy replaced delegate execution with a terminating tool result. Read tools remained available. No worker ran in this evaluation.

| Expected decision | Cases (one-based) | Matched |
| --- | --- | ---: |
| Answer directly | 1, 6, 11, 15 | 4/4 |
| Ask before work | 4, 7, 13, 17, 20 | 5/5 |
| One job | 2, 5, 9, 12, 16, 18 | 6/6 |
| Two jobs | 3, 8, 14, 19 | 4/4 |
| Three jobs | 10 | 1/1 |

All 20 routing decisions matched, above the 17/20 threshold. Zero-job replies were inspected to distinguish explanations from questions. Case 4 suggested one of two identical configs before asking. Keep the confirmation. All 17 proposed jobs had titles and only one included steps. The action fallback matters. These counts measure routing only. They cannot establish correct edits, good model selection or working permissions.

The 20 runs took 91.5 seconds and recorded 22,932 input and 2,218 output tokens, with zero cache reads. The repository rates imply $0.2722 notional. Together with the earlier 18 matched runs this uses 38 of the 78 approved trials.

## Step marker estimate

Replaying the nine specialist tool definitions across their 32 recorded worker requests with o200k_base gives 1,134 extra tokens (126 per job) for an optional integer field on the existing tools and one marker per job. A separate step tool with an integer argument, one call and a minimal result per job adds at least 1,136 tokens (126.2 per job). This estimate excludes provider framing and any extra model requests for a separate call. The field can be sent on a useful call. Add it only for jobs with planned steps.
