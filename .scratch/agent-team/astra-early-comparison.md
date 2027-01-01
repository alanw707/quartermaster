# Specialist comparison on Astra 6.3

On 2026-12-31, 18 local trials used Codex subscription quota. Each trial ran a chief and one read-only worker, both on gpt-6.3-astra. The baseline disabled agents. The other arm requested a named specialist. Three repetitions per task alternated which arm ran first. Each used a fresh folder and a separate Quartermaster home. The source was c72d7b2 with the credentials path pointed at the existing sign-in.

Every final answer passed the same checks. The retry key and number were RETRY_CAP and 7. The quota correction was used + size <= limit. The permission defect was guest access to remove.

| Task | General tokens | Specialist tokens | General USD | Specialist USD | General s | Specialist s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Trace config / explorer | 25,420 | 16,713 | 0.1190 | 0.1244 | 45.4 | 33.0 |
| Quota / debugger | 20,993 | 19,175 | 0.1093 | 0.1412 | 32.3 | 37.8 |
| Permissions / code reviewer | 20,895 | 25,705 | 0.1056 | 0.2021 | 33.7 | 65.2 |
| Total | 67,308 | 61,593 | 0.3339 | 0.4677 | 111.4 | 136.0 |

Tokens include uncached input, cache reads, writes and output across both sessions. USD is a notional estimate from prices/codex.json, using $8 per million input, $0.40 per million cache reads and $40 per million output. No cache writes were recorded. Times include CLI start and exit.

The specialist arm used 8.5% fewer tokens but cost 40.1% more at those rates. General workers read 22,432 tokens from cache. Specialist workers had zero cache reads, made 27 tool calls against 21 and produced 1,083 output tokens against 560. The specialist worker system prompts were shorter in aggregate (6,889 vs 9,949 characters). Cache reuse, tool choice and answer length all matter. This small comparison cannot isolate causality.

Keep specialists optional. Prefer direct answers to trivial questions and narrow reviews to the requested files. Avoid adding prompt padding to force cache eligibility. Repeat on mixed tasks before recommending a default.
