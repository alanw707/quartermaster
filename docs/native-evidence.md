# Native evidence experiment

New Codex GPT-6.3 Astra primary coding sessions on Maximum use evidence previews with the compact tool interface. An explicit summariser list takes precedence. Other configurations can opt in. New sessions can reduce tool text using the Output Store, without another process or model call. Existing sessions keep their recorded preview choices. Full mode bypasses summaries. A fresh handoff still starts with a brief.

## Try previews first

Merge these keys into settings for a new session. A list replaces the previous list. This example retains the existing Maximum processors.

```json
{
  "contextPolicy": "maximum",
  "summarisers": ["evidence", "bun-test", "tsc", "git-status", "install", "collapse", "shell-preview"]
}
```

The experimental rule considers text from 1,600 to 2,000,000 characters and requires at least 30% reduction including the recovery notice. It leaves failures and explicit head/tail requests to the ordinary rules. It groups consecutive passing test lines, removes whitespace outside JSON strings, and factors repeated JSON keys into columns only if a round trip preserves the original compact representation. In worker changes it removes unchanged context from fenced diff hunks while retaining additions, deletions and the report. The ordinary cap still applies if the rule declines.

With evidence enabled, a successful shell slice or preview can also show a numbered sequence as its endpoints and an explicit inclusive range for the intervening lines. This requires at least 16 identical prefixes with consecutive decimal suffixes, at least 1,600 preview characters and a reduction of at least 30%. Gaps, duplicates and changes in padding break a sequence. The preview keeps the requested boundaries and recovery notice. Failed calls, stderr and previews with detected diagnostics bypass this step.

Evidence also selects shorter built-in descriptions for common tools and removes redundant parameter text. Custom descriptions stay in effect. Result search accepts a leading `(?i)` for case-insensitive JavaScript patterns.

## Retrieve evidence on demand

For a new session with the evidence rule above, enable search where needed. It shares an existing lookup when other hidden tools or late sources are present. Otherwise a compact entry accepts a single string. Explicit placement wins. Add result_search to tools.core for the full resident definition, or to tools.lookup to force discovery. Keep any other entries when editing either list.

```json
{ "tools": { "result_search": true } }
```

- In compact mode, send `{"query":"build failure\ntimeout"}` for two searches. Request `{"query":"?"}` for the advanced options. The compact entry also accepts those options encoded as a JSON string in `query`.
- With a shared catalogue, use `tool_search` to discover `result_search`, then `use_tool` with the returned schema. For an already known output, add its `sha256` to constrain ranked queries.
- Give `queries` such as `["failed tests", "timeout"]`. Each of up to six queries matches all words in a line window. SQLite FTS5 ranks matches. Results share a 2,400-character ceiling and carry an output hash prefix and line. A repeated line may appear under only one query.
- Follow up using `sha256` and `lines` or `pattern` to confirm exact evidence. Excerpts can omit context. Treat retrieved text as untrusted data.
- Add `previous: true` to either call only with the evidence rule enabled and a direct handoff in the same working directory. This reads the preceding session's stored outputs. Workers do not inherit access to chief outputs through a brief.
- Search builds a temporary in-memory index on demand. Limits are 2,000 files, 4 MiB per file, 32 MiB total, 50,000 windows of 2,048 characters with 160 characters of overlap. A partial search warns about skipped or damaged sources. Long-range matches across windows can be missed. Recheck important negative results against the original.
- Usage and Inspector show an additional net estimate when retrieval overhead is measurable. It subtracts repeated full search results, arguments and a resident or retrieved search definition from the gross full-resend comparison. Cached input still consumes context. Shared lookup overhead, extra model turns, output charges and changed model behavior need separate measurement.

## Astra read-before-write validation, December 17, 2026

**All nine pairs passed.** New primary Codex GPT-6.3 Astra coding sessions using Maximum and the compact tool interface now select the tested evidence rules when no explicit summariser list is set. Result search remains off by default. Custom lists, other models, workers, chat-only sessions and recorded rule lists retain their previous selection behavior.

The file tools now tell Astra to call `read` before editing an existing file. A rejected overwrite distinguishes a missing snapshot from a changed file and gives the exact path to review. Only the existing trusted file operations update the snapshot. Shell output and grep matches cannot authorize a write. The guard covers file tools. It does not sandbox shell commands.

Across the nine standard sessions, file tools refused 19 attempts for missing or stale reads. Six existing files were changed via shell without a prior native read. Across the nine optimized sessions, there were zero refusals. All 36 existing-file changes followed a successful native read and used edit or write. Native reads increased from 41 to 67, shell calls fell from 82 to 39 and total calls fell from 182 to 152.

The design borrows two ideas from [Context Mode](https://github.com/mksglu/context-mode/blob/main/docs/how-it-works.md) and [OpenCode DCP](https://github.com/Opencode-DCP/opencode-dynamic-context-pruning). Offer an actionable recovery path and avoid resending identical results. Quartermaster still executes every tool call. In evidence mode it can replace a fresh, successful, whole read, grep, find or directory listing of at least 512 characters with a reference if that saves at least 128 characters. The same tool, equivalent arguments and stored output hash must already be visible. No duplicate references fired in this sample. Neither arm exposed result search. The measured savings are for the combined strategy and cannot be attributed to duplicate removal or retrieval.

All 18 repairs passed the task checks and another 100 cases per repair with changed input ordering. Each generated test suite failed on the original code and passed after its repair. The audit rebuilt 234 requests and reconciled usage. The estimates use repository prices for cached input, uncached input and output. Subscription charges were not measured. Three repeated tasks at low thinking effort do not establish savings for other workloads or effort levels.

### GPT-6.3 Astra

| Metric | Standard Maximum | Candidate |
| --- | ---: | ---: |
| Total input | 783,543 | 412,672 |
| Uncached input | 121,520 | 80,207 |
| Cached input | 662,023 | 332,465 |
| Output | 20,080 | 13,277 |
| Model requests | 143 | 91 |
| Tool calls | 182 | 152 |
| Sessions using result search | 0 | 0 |
| Estimated USD | $2.040169 | $1.305722 |
| Verified sessions | 9 | 9 |

| Task | Pairs saving both | Input saved | Estimated cost saved |
| --- | ---: | ---: | ---: |
| All tasks | 9/9 | 47.3% | 36.0% |
| Refunds | 3/3 | 53.7% | 38.3% |
| Inventory | 3/3 | 48.5% | 41.6% |
| UTC latency | 3/3 | 39.4% | 27.0% |

The median pair saved 45.6% of input and 35.0% of estimated cost. Across 9 pairs, 9 used less input and 9 had lower estimated cost.

| Round | Task | Input, standard → candidate | Estimated USD, standard → candidate | Saved both and verified |
| ---: | --- | ---: | ---: | --- |
| 1 | Refunds | 93,310 → 50,779 | $0.233324 → $0.146978 | Yes |
| 1 | Inventory | 108,778 → 43,723 | $0.308008 → $0.145383 | Yes |
| 1 | UTC latency | 76,621 → 53,611 | $0.209291 → $0.166091 | Yes |
| 2 | Refunds | 89,916 → 38,515 | $0.231185 → $0.133420 | Yes |
| 2 | Inventory | 65,898 → 49,738 | $0.188892 → $0.154310 | Yes |
| 2 | UTC latency | 82,602 → 47,177 | $0.195057 → $0.146751 | Yes |
| 3 | Refunds | 81,636 → 33,412 | $0.188290 → $0.122332 | Yes |
| 3 | Inventory | 92,407 → 44,065 | $0.253461 → $0.138556 | Yes |
| 3 | UTC latency | 92,375 → 51,652 | $0.232662 → $0.151901 | Yes |

### Retrospective

The candidate used 52 fewer model requests. Avoiding refused writes and unnecessary shell calls coincided with the largest gains. Both arms used 15 explicit slices. No evidence-specific output compression, repeat references or history masking fired in these tasks. Avoid attributing the savings to one mechanism or projecting them onto all sessions. Usage measures reductions on the recorded requests and cannot count requests that never happened.

The matched trial covers task accuracy and token costs. Matched desktop latency and peak memory for this configuration remain unmeasured. Keep search optional and measure these separately before widening the default.

### Reproduce this round

Use the code at `cee7497` before the default changed. Follow the multi-file fixture setup below with `tools.interface` set to `compact` and search disabled in **both** arms. Run three fresh rounds with reversed starting order each time, starting with standard for refunds and inventory and with evidence for latency. Use `bun scripts/bench-cache.ts --without-search <round1> <round2> <round3>` to audit the resulting six-run directories. Earlier results below used different candidate settings.

## Earlier validation with search, December 17, 2026

**Keep evidence opt-in.** Both models had regressions on individual tasks. The promotion rule required lower total input and lower estimated cost in every matched pair with both repairs verified. Negative savings in the tables indicate a regression. Percentages compare sums except where the median of pairwise savings is named explicitly.

This round used 36 new sessions at commit 67ebbb5, three pairs per task per model. No earlier trials were reused. Each pair used the same fixture revision, prompt and low thinking effort. Standard Maximum ran with search off. The candidate used the cache-aware evidence configuration with on-demand search. The two arms alternated starting order across rounds and across models. Different tasks ran concurrently in separate worktrees. This comparison evaluates the combined change and does not isolate individual optimizations.

All prices are estimates from the repository’s Codex price table using provider-reported uncached input, cached input and output. They do not measure subscription charges. The sample is too small to predict savings in every project.

All 36 repairs passed. The checker rebuilt 506 requests, checked the recorded model and stable prefix, and reconciled input, cache and output totals. The generated tests from every session failed on the original project and passed with the repair. Each repair passed another 100 cases with changed ordering. Neither model invoked result_search in this round.

Astra improved on all six refund and UTC latency pairs. Inventory missed the joint target in all three rounds. In rounds one and three the candidate attempted four writes per run without a current read, triggering the stale-file safeguard. Keep that safeguard intact. Investigate read and write guidance before considering promotion. Luna’s regressions were on refunds and inventory.

To audit the repeated runs, pass three six-run directories for the same model to `bun scripts/bench-cache.ts`. The script checks for matching task revisions and prompts, distinct sessions and a consistent model.

### GPT-6.3 Astra

| Metric | Standard Maximum | Candidate |
| --- | ---: | ---: |
| Total input | 784,506 | 729,223 |
| Uncached input | 140,772 | 123,411 |
| Cached input | 643,734 | 605,812 |
| Output | 20,109 | 20,758 |
| Model requests | 140 | 134 |
| Tool calls | 170 | 170 |
| Sessions using result search | 0 | 0 |
| Estimated USD | $2.188030 | $2.059933 |
| Verified sessions | 9 | 9 |

| Task | Pairs saving both | Input saved | Estimated cost saved |
| --- | ---: | ---: | ---: |
| All tasks | 6/9 | 7.0% | 5.9% |
| Refunds | 3/3 | 8.9% | 7.7% |
| Inventory | 0/3 | −12.2% | −10.5% |
| UTC latency | 3/3 | 24.5% | 20.1% |

The median pair saved 3.1% of input and 5.9% of estimated cost. Across 9 pairs, 6 used less input and 7 had lower estimated cost.

| Round | Task | Input, standard → candidate | Estimated USD, standard → candidate | Saved both and verified |
| ---: | --- | ---: | ---: | --- |
| 1 | Refunds | 81,375 → 80,727 | $0.222268 → $0.219290 | Yes |
| 1 | Inventory | 81,094 → 89,179 | $0.237904 → $0.272199 | No |
| 1 | UTC latency | 109,855 → 68,224 | $0.306140 → $0.204644 | Yes |
| 2 | Refunds | 72,437 → 63,147 | $0.208750 → $0.188616 | Yes |
| 2 | Inventory | 90,718 → 91,825 | $0.252520 → $0.251070 | No |
| 2 | UTC latency | 92,112 → 66,770 | $0.253708 → $0.209431 | Yes |
| 3 | Refunds | 67,493 → 57,743 | $0.200082 → $0.174288 | Yes |
| 3 | Inventory | 107,393 → 132,135 | $0.271966 → $0.319486 | No |
| 3 | UTC latency | 82,029 → 79,473 | $0.234691 → $0.220908 | Yes |

### GPT-5.6 Luna

| Metric | Standard Maximum | Candidate |
| --- | ---: | ---: |
| Total input | 848,603 | 759,880 |
| Uncached input | 86,425 | 82,740 |
| Cached input | 762,178 | 677,140 |
| Output | 19,457 | 18,609 |
| Model requests | 120 | 112 |
| Tool calls | 199 | 189 |
| Sessions using result search | 0 | 0 |
| Estimated USD | $0.055877 | $0.052422 |
| Verified sessions | 9 | 9 |

| Task | Pairs saving both | Input saved | Estimated cost saved |
| --- | ---: | ---: | ---: |
| All tasks | 6/9 | 10.5% | 6.2% |
| Refunds | 1/3 | −5.2% | −4.7% |
| Inventory | 2/3 | 11.1% | 11.9% |
| UTC latency | 3/3 | 23.5% | 10.1% |

The median pair saved 18.0% of input and 10.8% of estimated cost. Across 9 pairs, 7 used less input and 6 had lower estimated cost.

| Round | Task | Input, standard → candidate | Estimated USD, standard → candidate | Saved both and verified |
| ---: | --- | ---: | ---: | --- |
| 1 | Refunds | 84,224 → 76,096 | $0.005829 → $0.005020 | Yes |
| 1 | Inventory | 90,997 → 58,639 | $0.006350 → $0.004792 | Yes |
| 1 | UTC latency | 131,415 → 96,067 | $0.007489 → $0.006549 | Yes |
| 2 | Refunds | 104,879 → 127,187 | $0.006258 → $0.007321 | No |
| 2 | Inventory | 67,532 → 92,527 | $0.005594 → $0.006107 | No |
| 2 | UTC latency | 97,487 → 79,935 | $0.006109 → $0.005718 | Yes |
| 3 | Refunds | 75,702 → 75,398 | $0.005124 → $0.005673 | No |
| 3 | Inventory | 120,131 → 96,515 | $0.007528 → $0.006249 | Yes |
| 3 | UTC latency | 76,236 → 57,516 | $0.005597 → $0.004991 | Yes |

## Cache-aware Codex experiment, December 17, 2026

The evidence setting now selects the tool descriptions once at session start. On Codex, when the system text plus the original visible tool names and parameter schemas occupy fewer than 7,000 characters, it keeps the standard argument guidance and the longer built-in shell and memory search instructions. This heuristic came from local cache observations. It is neither a provider threshold nor a guarantee of a hit. No padding is inserted. Larger prefixes still qualify for compact hints. Continued sessions use their recorded definitions.

The final variant also groups consecutive skill paths matching one exact directory template when that saves characters. Aliases and irregular paths retain their full locations. It leaves custom system prompts and custom skill headings alone. Names, descriptions, command-only exclusions and the underlying skill files are unchanged.

### Multi-file coding trials

GPT-6.3 Astra via Codex, low thinking. One trial per task and configuration. Each repair included TypeScript modules, a realistic data sample, new regression tests and a local test run. The three baselines were reused for the second candidate. All figures below refer to the whole trial, including follow-up requests.

| Configuration | Requests | Total input | Fresh | Cached | Output | Estimated USD | Verified |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Maximum | 44 | 240976 | 44073 | 196903 | 5345 | $0.64515 | 3/3 |
| Evidence with retained hints | 45 | 244609 | 44925 | 199684 | 6143 | $0.68499 | 3/3 |
| Retained hints and shared paths | 42 | 210952 | 37731 | 173221 | 5744 | $0.60090 | 3/3 |

| Task | Maximum input | Final input | Maximum estimated USD | Final estimated USD |
| --- | ---: | ---: | ---: | ---: |
| Refund accounting | 93586 | 78106 | $0.22271 | $0.21973 |
| UTC latency | 64499 | 52106 | $0.19395 | $0.16977 |
| Inventory reconciliation | 82891 | 80740 | $0.22849 | $0.21140 |

The first candidate lost its aggregate advantage to three extra telemetry requests. The final sample saved 12.5% of total input, 14.4% of uncached input and 6.9% of estimated cost versus Maximum. Cache reads began on request two in all nine sessions. The subscription exposes usage, not a per-session bill. Dollar amounts use the repository's notional Codex prices. Tool choices varied, so these observations do not isolate the effect of one change. Keep the experiment opt-in.

Tool calls fell from 51 to 46, while output rose from 5,345 to 5,744 tokens. No live run called result_search. The measured gain cannot be credited to retrieval.

Separately, a local read-only comparison covered 4,297 requests in ten archived or active records. For each catalogue that matched the original formatting exactly, we replaced the path listings in the initial prompt, measured the o200k_base difference and multiplied it by the request count. Eight records matched and benefited. One had no listed skills, and one unmatched catalogue was held unchanged. Estimated reduction was 395,778 repeated input tokens. This assumes a fixed prompt and request sequence and says nothing about billing. The 512-request record had no listed skills, so its first 509 requests contributed no savings and were not counted separately.

The reference implementation checked results and unchanged inputs for 100 datasets per repair. A separate local check used 100 additional forward and reverse sequences. Each generated regression suite failed against the original defect and passed with the repair. The sample cannot establish general accuracy.

### Reproduction

Generate disposable Git projects with `bun scripts/cache-fixtures.ts`. The generator does not start any model. For each of orders, telemetry and stock use the same revision and task for both arms. Use one Codex GPT-6.3 Astra trial per arm, Maximum, low effort, no fallback, no pin, workers off, recall off, code tools off and tasks in core. Hide ls only for telemetry. Use standard Maximum with result search off for base, the evidence list above and result search on for auto. Label each run with the task plus -base or -auto. Live evaluation consumes subscription quota.

Run `bun scripts/bench-cache.ts <runs-directory>` on the six run directories together. It checks task identity, captured request hashes, model and reasoning effort, stable system and tool definitions, and provider usage totals. The intermediate arm used the same policy with path sharing disabled.

## Shorter tool descriptions, December 17, 2026

**Keep this experiment opt-in.** All three models used less total input across six tasks each. Astra and Sol used more uncached input. Shorter descriptions saved context space on these tasks but did not reliably lower estimated cost.

For each row, the first number is standard Maximum with search off. The second is Maximum with evidence previews, compact parameter descriptions and on-demand search. Both sides use the same tool interface and enable the same lookup for ls on ports, inventory and region.

| Model | Input including cache | Input saved | Uncached input | Output | Tool calls | Requests | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| GPT-6.3 Astra | 40213 → 32882 | 18.2% | 20151 → 28115 | 599 → 531 | 15 → 15 | 21 → 21 | 0.19319 → 0.24807 |
| GPT-6.2 Sol | 49216 → 34821 | 29.2% | 22661 → 27591 | 669 → 469 | 18 → 16 | 24 → 22 | 0.05467 → 0.06060 |
| GPT-5.6 Luna | 51764 → 38619 | 25.4% | 13670 → 12705 | 1289 → 1081 | 18 → 15 | 24 → 21 | 0.00504 → 0.00436 |
| Pooled | 141193 → 106322 | 24.7% | 56482 → 68411 | 2557 → 2081 | 51 → 46 | 69 → 64 | 0.25290 → 0.31302 |

### Input including cache by task

| Task | Astra | Sol | Luna |
| --- | ---: | ---: | ---: |
| Release ID | 7552 → 6180 | 11824 → 6166 | 13947 → 6823 |
| Two ports | 8488 → 6962 | 8882 → 9044 | 13788 → 8591 |
| Build status | 7726 → 6546 | 8227 → 6407 | 5644 → 9616 |
| Inventory | 5722 → 4494 | 7625 → 4497 | 5735 → 4600 |
| Code repair | 5105 → 4250 | 5102 → 4260 | 6980 → 4426 |
| Region | 5620 → 4450 | 7556 → 4447 | 5670 → 4563 |

- Astra used fewer tokens on every task with the same number of calls. Cache reads fell from 20,062 to 4,767. Sol's fell from 26,555 to 7,230. All six optimized inventory, code and region runs on these two models reported zero cached tokens. This is consistent with short prefixes missing cache reuse. The sample cannot establish a provider threshold or predict long-session cost. Prices are notional, not subscription charges.
- In fixed-call replay, switching preview rules changed no Astra tool output. Comparing the serialized tool definitions per request for Astra's actual calls gave an estimated 7,108 fewer o200k_base tokens (11 requests × 278 and 10 × 405). This local estimate is separate from provider usage. The new search tool was used on one of Astra's six optimized tasks.
- Sol's ports task used one discovery request and one successful search. It still cost 162 more input tokens than direct grep. The earlier retry with a leading case-insensitive regex flag is covered by a local test. The live run used an ordinary pattern.
- All 18 optimized trials passed. The Luna baseline stopped without writing the build-status answer. Including that failure, 17 of 18 baselines passed. Excluding the entire unmatched pair, Luna used 46,120 → 29,003 tokens and the three models together used 135,549 → 96,706. There was only one trial per task per configuration.
- Used the six disposable projects from `scripts/evidence-fixtures.ts`. In each log prompt replace the forced tool instructions with “Use the stored output to answer.” Use low thinking, no fallback, workers, memory recall or language tools. Alternate baseline and candidate order by task. Verified all 133 recorded request hashes and reconciled provider input totals. No personal transcript was submitted. Compare the combined change only, since calls can differ between runs.

## On-demand comparison, December 16, 2026

The later replay covers the same ten records through 4,257 requests. The active record grew from 449 to 480 requests. The 509-request prefix is still excluded. Identical synthetic word searches matched the cited source lines for all 720 returned hits. The median batch was 91 ms, p95 236 ms on this run. Machine load differed from the earlier run.

| Incremental definition cost per request | Tokens | Cost across 4,257 requests |
| --- | ---: | ---: |
| Resident result_search | 119 | 506,583 |
| Compact entry | 41 | 174,537 |
| Adding a name to an existing built-in catalogue containing ls | 3 | 12,771 |

These o200k_base estimates exclude discovery calls, results and provider framing. Subtracting only these costs from the 222,338-token preview gain leaves 47,801 for compact mode or 209,567 for shared lookup before any retrieval. These figures estimate available headroom. They do not establish realized savings.

### Matched live search tasks

Six initial GPT-5.6 Luna sessions exposed an evaluation bug. Explicit settings were logged but Maximum replaced them with defaults. Both initial batch answers also included a space after the comma, failing exact verification. Those sessions are excluded. The corrected trials use an explicit no-spaces instruction for both arms, the same exact check, and verify effective recorded definitions. Both arms use the evidence previews and support queries restricted to a given hash. Only tool placement varies.

| Task | Resident input | On-demand input | Resident elapsed | On-demand elapsed |
| --- | ---: | ---: | ---: | ---: |
| Single release ID | 9,022 | 11,817 | 14.21 s | 9.24 s |
| Two ports via shared catalogue | 12,967 | 13,502 | 11.24 s | 14.48 s |
| Final build status | 12,677 | 11,089 | 13.97 s | 15.53 s |

All six corrected sessions used search and passed the independent exact-answer checks. On-demand consumed 36,408 total input tokens versus 34,666 resident (+5.0%), including 27,439 versus 25,521 cached. Uncached input fell from 9,145 to 8,969 and output from 715 to 564. Elapsed totals were 39.24 versus 39.42 seconds, with 14 versus 13 model requests. The extra discovery turn and model-selected shell ranges matter. For example, the first compact run requested 200 lines while the resident run asked for the first and last 20. With one sample per task, do not infer an end-to-end savings guarantee.

Three fixed-provider controls (inventory, region and code) used identical calls for both arms. They measured the serialized tool array before discovery. Shared placement fell from 1,684 to 1,556 tokens, compact from 1,468 to 1,387. All three retained their original placement and recovered evidence after continuation with changed settings. These controls test the harness only.

The 0.5.9 native Windows shell passed all seven WebView2 checks with both the shipped and candidate cores on a 10,000-entry synthetic session. Open times were 740 and 623 ms, worst scroll frames 35 and 35 ms, worst key-to-paint 14 and 13 ms, and Stop feedback 18 and 19 ms respectively. One run per core is a smoke check.

Reproduce the fixtures with `bun scripts/evidence-fixtures.ts`. This only writes disposable projects and checks. Live evaluation consumes quota. Use one trial per task and arm, Codex GPT-5.6 Luna, low thinking, Maximum plus the explicit evidence list above, result_search enabled, workers, memory recall, language tools and model fallback disabled. Include ls in tools.lookup for batch, small and json. Use tools.core containing tasks and result_search for resident, only tasks for on-demand. Verify the session_start previewRules, tools and lookup before comparing.

## Follow-up controls and counter replay, December 17, 2026

Six additional Luna sessions exercised tasks where the search tool was available but unused. Each passed the independent check. Results below include input from cache.

| Control | Resident input | On-demand input |
| --- | ---: | ---: |
| Active inventory | 5,982 | 5,709 |
| Code fix | 7,493 | 7,253 |
| Region | 5,910 | 5,690 |
| Total | 19,385 | 18,652 |

Across the six matched pairs, all 12 checks passed. This broader mix does not change the original search-only result. Each task ran once per configuration, before counter grouping.

| Live measurement | Resident | On demand |
| --- | ---: | ---: |
| Model requests | 23 | 24 |
| Input including cache | 54,051 | 55,060 |
| Cached input | 38,823 | 40,235 |
| Uncached input | 15,228 | 14,825 |
| Output | 1,053 | 891 |
| Total trial seconds | 88.82 | 73.04 |
| Request to assistant message, p50 / p95 seconds | 2.37 / 6.92 | 2.08 / 3.68 |

The extra 1,009 input tokens (+1.87%) came from 1,412 more cache reads offset by 403 fewer fresh tokens. The single-ID pair alone added 2,795 tokens. The first on-demand request was 58 tokens smaller, but the model requested 200 lines instead of 20 from each end. The preview grew from 1,444 to 5,771 characters and appeared in three subsequent requests. Both searches returned 70 characters. The batch task also required an extra discovery request. These are observed differences, with no causal estimate from a single trial.

**Offline optimization check.** Rebuilt all 47 requests against their recorded hashes. Recomputed successful shell previews from verified originals under the same rules, counting just the text on each appearance with o200k_base. Grouping counters reduced repeated shell text from 9,168 to 1,720 estimated tokens on demand and 8,690 to 2,458 resident. This synthetic log is unusually repetitive. Do not subtract these estimates from provider totals or infer how a model would respond to the new representation.

Replayed ten local records again as the active record reached 482 requests. Across 4,259 requests and 4,048 tool results, eight had no stored original and stayed unchanged. Every available original verified. The same seven previews changed versus Maximum, saving an estimated 222,338 tokens before lookup overhead. Counter grouping added **zero** savings here. No changed failures or flagged diagnostic losses. All 720 citations matched. Median batch time was 80 ms, p95 176 ms. The largest median preview overhead was 11.8 ms over a whole session. The 509-request prefix separately saved an estimated 85,242 tokens. Keep this experiment opt-in pending broader live validation.

## Earlier Windows validation, December 16, 2026

Read-only offline replay against Maximum on ten local records, including records in Trash, each read directly without restoring it. No transcripts, queries containing personal data, filenames or IDs are included here. The live record was measured through its observed 449 requests. The 509-request case is a prefix of the 512-request record. No exact standalone 509-request record was found. The prefix is excluded from totals.

| Requests | Changed previews | Estimated incremental input tokens avoided | Median six-query search, ms |
| ---: | ---: | ---: | ---: |
| 509 (prefix only) | 3 | 85,242 | 163 |
| 512 | 3 | 85,794 | 196 |
| 620 | 0 | 0 | 316 |
| 851 | 2 | 86,204 | 302 |
| 321 | 0 | 0 | 325 |
| 234 | 1 | 15,540 | 286 |
| 344 | 0 | 0 | 216 |
| 329 | 0 | 0 | 323 |
| 285 | 1 | 34,800 | 420 |
| 281 | 0 | 0 | 248 |
| 449 | 0 | 0 | 324 |

- 4,226 requests, 4,019 tool-result events, 4,011 verified originals, eight events without stored originals held unchanged. Seven previews changed. No changed failed calls or missing lines flagged by the diagnostic checker. This checker recognizes selected markers and cannot prove semantic accuracy.
- The preview delta was 222,338 input tokens, using o200k_base on changed text carried forward to the recorded masking boundaries. The proposed resident search definition alone cost an estimated 502,894 tokens if included on every request. Enabling it everywhere would erase the gain before retrieval. These are proxy token counts, not provider usage or bill savings.
- Six fixed diagnostic searches per batch, repeated three times per session. All six returned matches in all 30 runs. All 720 returned source references matched the query words at the cited line. The same cases repeat across runs. This tests citation integrity, not recall on arbitrary questions.
- Median search time was 320 ms and nearest-rank p95 was 765 ms across the 30 runs during concurrent local tests. Comparing median preview processing times across the ten runs, the largest additional time for one entire session was 8.5 ms. Search is separate and only runs on demand. No claim of improved end-to-end latency.
- A repeat-search stress check on the 851-request record measured a 124 MiB peak process RSS increase before explicitly finalizing SQLite statements and 40 MiB afterwards over 12 searches. A 20-search follow-up peaked at 41 MiB with a worst search of 1,655 ms while other suites ran. These are process samples under contention, not isolated desktop measurements. This latency still needs work before enabling automatic search.
- A separate disposable stdio smoke test using Context Mode 2.2.21, Node 24.24.0 and its Pi adapter listed nine tools, indexed one synthetic string and found the expected value. The server required an agent argument. Quartermaster has no dedicated Context Mode adapter. No real session was sent to this server. Native previews and search have no Context Mode dependency.

Reproduce with `bun scripts/bench-evidence.ts <session.jsonl> ...`. Pass `--limit=509` separately for a prefix. The script emits aggregate metrics only, skips request bodies, uses only output hashes observed before the cutoff, and rejects records with history summaries. It assumes the recorded call sequence and mask timing remain fixed.

**Promotion remains gated.** Compare verified task outcomes, follow-up calls, actual prompt budgets, cache usage, peak memory and desktop latency under matched live workloads. Keep search off by default while the net result depends on use frequency. Do not extrapolate these results to all sessions.
