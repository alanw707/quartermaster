# Inspector and Context Usage API categories

`GET /api/sessions/:id/requests/:n` returns the same wire-level `parts` for a verified request: `system_prompt`, `tool_definitions`, `user_message`, `model_reply`, and `tool_result`. A part may have an optional `breakdown` when its source can be established from the record and the verified wire. Use the part or its breakdown, not both: the sections sum to the parent's `estimatedTokens` and `cachedTokens`. The breakdown does not change raw bytes, hashes, or the request's cached-prefix estimate.

`GET /api/sessions/:id/context` groups the last successful request of each turn. `turns[].categories` always contains the five wire category keys. They are residual counts: attributed tokens move out of their wire category into the more specific category. Specific keys are optional; present keys may have a zero estimate after rounding. Sum all category values once to get `turns[].total`, the reported input total (including cache reads and writes), or a local estimate if usage was not reported. These are estimated splits, not bills or additional usage. `largestParts` remains at wire-part granularity.

| Specific category | What it counts |
| --- | --- |
| `base_instructions` | Rendered system and append-system text not separately attributed to another fragment. |
| `persona` | Sent text from `PERSONA.md`. |
| `startup_memory` | Selected memory index and pinned bodies rendered into the system prompt. |
| `recalled_memory` | A sent user message aligned to a recorded `user_message` with `by: "memory"`. History summaries and memory tool results are not recall messages. |
| `instruction_file` | Rendered instruction file sections, including headings. |
| `skills_heading` | Sent text from `SKILLS-HEADING.md`. |
| `skills_catalogue` | Rendered skill listings in the system prompt, not the skills' bodies. |
| `invoked_skill` | A sent slash-skill expansion, including its invocation arguments. |
| `mcp_definitions` | Verified resident MCP definitions or actual schema-bearing matches in a recorded `tool_search` result. Registered names alone do not count. |
| `mcp_call` | Aligned model calls targeting a registered MCP tool, direct or via `use_tool`. A call can count even when execution is denied. |
| `mcp_result` | Aligned, unmodified result content with recorded MCP bridge origin. Recorded mask references, local denials, dispatch failures, rewritten results and cases without origin evidence stay `tool_result`. |

Unattributed content, including older records without the corresponding provenance, stays in its original wire category. The report does not consult current instruction files, skills, or MCP servers to fill in missing evidence.

## Context savings

Open **Usage → Context savings** for one session estimate. Expand it to see which mechanisms contributed. When retrieval costs are measurable the total subtracts them once. If only some requests have reported usage and retrieval costs cover the entire session, the report omits the percentage. **How savings are estimated** explains the comparison. For a single request, open **Inspector → This request**. The **≈ saved** column attributes the reduction to the relevant output or history summary. Hover over **≈ sent** to see the local size estimate.

- The baseline sends the full stored tool text on every recorded request that would have carried it. Previews count the difference from that text. References (including repeated results) count only the additional change from the preview.
- A summary replaces its covered messages. Inside that prefix the comparison uses the original previews before masking, then subtracts the summary once. A later summary replaces the earlier summary. Expanding text can reduce net savings.
- Counts include retries and repeated input. Cached text was sent and earns no extra savings. This measures estimated text reduction within one session. It excludes cross-session handoffs, images, avoided tool calls, model-specific framing and tools that were never loaded. It cannot establish how a model would have responded to different context or what a provider would have billed.
- Each text uses the o200k_base proxy, with a character estimate for large texts or after the tokenizer budget runs out. Intermediate texts keep the same weight through later reductions. Original files are hash-checked, with a 64 MiB read budget per report. Missing, inconsistent or over-budget outputs mark a partial result. The provider only reports tokens for what it received.

When the complete comparison fits the counting budget and no summary combines tools with other messages, the expanded report also shows the original and sent tool-text counts. The percentage uses original tool text as its denominator. It does not divide by the provider’s input total.

The session endpoint is `GET /api/sessions/:id/savings`. The request endpoint is `GET /api/sessions/:id/requests/:n/savings`. Both return signed preview, reference and summary deltas and a missing count. Request results include a bySeq map for the savingsSeqs on each part. The desktop loads the request overview first, then the report asynchronously. It fetches individual part text and raw bytes on demand. No original output text is returned by the savings endpoints.
