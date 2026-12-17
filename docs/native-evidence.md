# Native evidence experiment

Milestone 17 is opt-in. New sessions can reduce tool text using the Output Store, without another process or model call. Existing sessions keep their recorded preview choices. Full mode bypasses summaries. A fresh handoff still starts with a brief.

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
