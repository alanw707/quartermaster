# Command center comparison

Astra 6.3 through Codex, build 578e542, 24 disposable projects. Three repetitions per task per mode, no retries. Each run checked four files against expected contents (including untouched files, ignoring whitespace and comparing JSON structurally) and checked for unexpected files. These are small editing tasks, not evidence of general coding accuracy.

| Task | Mode | Checks | Input incl. cache | Output | Total | Estimated USD | Seconds |
|---|---|---:|---:|---:|---:|---:|---:|
| README typo | ordinary | 15/15 | 19209 | 287 | 19496 | 0.0746 | 21.2 |
| README typo | team | 15/15 | 19041 | 778 | 19819 | 0.1834 | 46.4 |
| Quota condition | ordinary | 15/15 | 19586 | 313 | 19899 | 0.0769 | 23.7 |
| Quota condition | team | 15/15 | 26551 | 962 | 27513 | 0.1650 | 55.2 |
| Two edits | ordinary | 15/15 | 20303 | 648 | 20951 | 0.0933 | 28.7 |
| Two edits | team | 15/15 | 38667 | 1570 | 40237 | 0.2852 | 67.6 |
| Three edits | ordinary | 15/15 | 21132 | 853 | 21985 | 0.1047 | 34.4 |
| Three edits | team | 15/15 | 57389 | 2304 | 59693 | 0.3687 | 90.2 |
| Single jobs | ordinary | 30/30 | 38795 | 600 | 39395 | 0.1515 | 44.9 |
| Single jobs | team | 30/30 | 45592 | 1740 | 47332 | 0.3484 | 101.6 |
| All | ordinary | 60/60 | 80230 | 2101 | 82331 | 0.3495 | 108.0 |
| All | team | 60/60 | 141648 | 5614 | 147262 | 1.0024 | 259.4 |

The lead alone used 48,110 tokens ($0.4244). Editors used 34,818 ($0.3145) and developers 64,334 ($0.2635). Workers alone used 99,152 tokens. Overall overhead was 78.9%. Single jobs together rose 20.1%, but the quota task rose 38.3%, over the 25% limit. Keep the center optional. Prefer an ordinary session for small edits.

Estimated prices per million tokens were $8 fresh input, $0.40 cached reads and $40 output. No cache writes were recorded. These estimates do not measure a subscription bill. Times sum wall seconds from sending through preview and acceptance where needed, with 350 ms polling and concurrent local tests. All roles used the same model, with permission to edit in disposable projects only.
