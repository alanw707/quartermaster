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

## Retrieve evidence on demand

Only enable search where needed. If the session already uses tool lookup, add `result_search` to its lookup list to avoid carrying the full definition on each request. Introducing lookup solely for this tool may cost more than it saves.

```json
{ "tools": { "result_search": true, "lookup": ["result_search"] } }
```

- Give `queries` such as `["failed tests", "timeout"]`. Each of up to six queries matches all words in a line window. SQLite FTS5 ranks matches. Results share a 2,400-character ceiling and carry an output hash prefix and line. A repeated line may appear under only one query.
- Follow up using `sha256` and `lines` or `pattern` to confirm exact evidence. Excerpts can omit context. Treat retrieved text as untrusted data.
- Add `previous: true` to either call only with the evidence rule enabled and a direct handoff in the same working directory. This reads the preceding session's stored outputs. Workers do not inherit access to chief outputs through a brief.
- Search builds a temporary in-memory index on demand. Limits are 2,000 files, 4 MiB per file, 32 MiB total, 50,000 windows of 2,048 characters with 160 characters of overlap. A partial search warns about skipped or damaged sources. Long-range matches across windows can be missed. Recheck important negative results against the original.
- Usage and Inspector show an additional net estimate when retrieval overhead is measurable. It subtracts repeated full search results, arguments and a resident search definition from the gross full-resend comparison. Cached input still consumes context. Shared lookup overhead, extra model turns, output charges and changed model behavior need separate measurement.

## Windows validation, December 16, 2026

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
