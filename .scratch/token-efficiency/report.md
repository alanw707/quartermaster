# Token efficiency: before and after

**Shorter tool descriptions were the only change to meet the adoption rule.** They cut tool definitions from 8,871 to 7,595 characters per request. Both the baseline and short descriptions passed all 12 trials. Estimated cost per verified task fell from $0.009937 to $0.009625 (3.1%). Requests rose from 166 to 185. With just three runs per task, the size of the saving remains uncertain.

Masking and history summaries reduced estimated input in replay. Both cost more per verified task in live runs and passed fewer checks. The command summarisers never activated in their 12 trials. The full-history run serves as a control because each trial contains one turn.

> All 96 trials ran on GPT-5.6 Luna through Codex. Dollar amounts are API-equivalent estimates at [OpenAI standard rates](https://developers.openai.com/api/docs/models/gpt-5.6-luna), not a bill. Each verified task passed typechecking, the project tests and its task-specific check.

The comparison uses revision `25ee34e` throughout. The trials ran in overlapping batches on one machine. Elapsed times include resource contention. The single-turn runner cannot measure session handoffs.

The audit reconstructed 1485 request bodies and checked their messages against the session records. It also checked the content hashes of 2127 stored tool results. A later fix to recognise repeated Bun failure lists is excluded from both this replay and the live measurements.

Made by `qm eval report` on 2026-12-12T17:41:07.298Z, over 8 runs of `evals/token-efficiency/tasks`.

**The rule.** A change is adopted only if the cost per verified task falls with the pass rate unchanged or better, no evidence lost and no permission changed, on live runs of one model and one harness revision with at least 3 trials of each task on each side. Evidence lost or a permission changed is against a change on any number of trials. Replay estimates come first: what a change would have saved on the baseline's recorded sessions, and whether the evidence survives it.

## Runs

| Run | Change | Model | Harness | Trials per task | Provider location | run.json |
| --- | --- | --- | --- | --- | --- | --- |
| `20261212-170054-edbecc` (baseline) | baseline | codex/gpt-5.6-luna | 0.4.8 (25ee34e) | 3 | remote | `<QM_HOME>/evals\runs\20261212-170054-edbecc/run.json` |
| `20261212-170220-13d056` (summarisers) | summarisers | codex/gpt-5.6-luna | 0.4.8 (25ee34e) | 3 | remote | `<QM_HOME>/evals\runs\20261212-170220-13d056/run.json` |
| `20261212-171524-d8a0ab` (masking) | masking | codex/gpt-5.6-luna | 0.4.8 (25ee34e) | 3 | remote | `<QM_HOME>/evals\runs\20261212-171524-d8a0ab/run.json` |
| `20261212-170220-e3c5fc` (result-search) | result-search | codex/gpt-5.6-luna | 0.4.8 (25ee34e) | 3 | remote | `<QM_HOME>/evals\runs\20261212-170220-e3c5fc/run.json` |
| `20261212-171517-63e5aa` (interface-short) | interface-short | codex/gpt-5.6-luna | 0.4.8 (25ee34e) | 3 | remote | `<QM_HOME>/evals\runs\20261212-171517-63e5aa/run.json` |
| `20261212-170220-1fe8e0` (interface-file) | interface-file | codex/gpt-5.6-luna | 0.4.8 (25ee34e) | 3 | remote | `<QM_HOME>/evals\runs\20261212-170220-1fe8e0/run.json` |
| `20261212-171550-46723c` (history-summary) | history-summary | codex/gpt-5.6-luna | 0.4.8 (25ee34e) | 3 | remote | `<QM_HOME>/evals\runs\20261212-171550-46723c/run.json` |
| `20261212-172816-532a21` (history-full) | history-full | codex/gpt-5.6-luna | 0.4.8 (25ee34e) | 3 | remote | `<QM_HOME>/evals\runs\20261212-172816-532a21/run.json` |

## Decisions

| Change | Switched on by | Replay estimate | Live run | Pass rate | Cost per verified task | Decision |
| --- | --- | --- | --- | --- | --- | --- |
| Summarisers (bun-test, tsc, collapse) | `--set 'summarisers=["bun-test","tsc","collapse"]'` | same tokens | `20261212-170220-13d056` (summarisers) | 12 of 12 (100%) → 10 of 12 (83%) | 0.009937 USD (notional) → 0.012357 USD (notional) | **not enough evidence** |
| Masking old tool outputs (ADR-0020) | `--set masking.on=true --set masking.contextShare=0.3 --set masking.keep=4 --set contextCap=0.1 --set handoff.contextShare=null` | −601,949 (−24.6%) tokens | `20261212-171524-d8a0ab` (masking) | 12 of 12 (100%) → 10 of 12 (83%) | 0.009937 USD (notional) → 0.015488 USD (notional) | **do not adopt** |
| The result\_search tool | `--set tools.result_search=true` | none (live only) | `20261212-170220-e3c5fc` (result-search) | 12 of 12 (100%) → 12 of 12 (100%) | 0.009937 USD (notional) → 0.010394 USD (notional) | **do not adopt** |
| Tool interface: short | `--set tools.interface=short` | none (live only) | `20261212-171517-63e5aa` (interface-short) | 12 of 12 (100%) → 12 of 12 (100%) | 0.009937 USD (notional) → 0.009625 USD (notional) | **adopt** |
| Tool interface: file | `--set tools.interface=file` | none (live only) | `20261212-170220-1fe8e0` (interface-file) | 12 of 12 (100%) → 11 of 12 (92%) | 0.009937 USD (notional) → 0.010202 USD (notional) | **do not adopt** |
| History summary (compaction) | `--set history.summarise=true --set history.contextShare=0.3 --set history.keep=8 --set contextCap=0.1 --set handoff.contextShare=null` | −1,219,167 (−49.9%) tokens | `20261212-171550-46723c` (history-summary) | 12 of 12 (100%) → 11 of 12 (92%) | 0.009937 USD (notional) → 0.012621 USD (notional) | **do not adopt** |
| Full history (no Handoff): the compaction comparison's other arm | `--set handoff.contextShare=null` | none (live only) | `20261212-172816-532a21` (history-full) | 12 of 12 (100%) → 12 of 12 (100%) | 0.009937 USD (notional) → 0.009748 USD (notional) | **not enough evidence** |
| Handoffs (compaction by a new session) |  |  |  |  |  | not measurable by this runner |

## Summarisers (bun-test, tsc, collapse)

- Switched on by `--set 'summarisers=["bun-test","tsc","collapse"]'`.
- Replay estimate: `qm replay <session> --on bun-test --on tsc --on collapse`.
- No evidence lost means: every failing test and compiler error a recorded result showed is still shown with the change, and replay verifies.

### Replay estimate

| Task | Trial | Session | Tokens sent (≈) | With the change (≈) | Difference | Verified | Evidence lost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1-noisy-tests | 1 | `20261212-170055-df2451` | 200,528 | 200,528 | same | yes | none |
| 1-noisy-tests | 2 | `20261212-170151-98e50a` | 232,825 | 232,825 | same | yes | none |
| 1-noisy-tests | 3 | `20261212-170243-29c47f` | 238,845 | 238,845 | same | yes | none |
| 2-repeated-reads | 1 | `20261212-170345-b844c1` | 253,913 | 253,913 | same | yes | none |
| 2-repeated-reads | 2 | `20261212-170441-150761` | 238,727 | 238,727 | same | yes | none |
| 2-repeated-reads | 3 | `20261212-170545-2ef434` | 210,420 | 210,420 | same | yes | none |
| 3-edits | 1 | `20261212-170647-43838a` | 99,123 | 99,123 | same | yes | none |
| 3-edits | 2 | `20261212-170748-0cca17` | 116,244 | 116,244 | same | yes | none |
| 3-edits | 3 | `20261212-170844-085923` | 99,508 | 99,508 | same | yes | none |
| 4-long-conversation | 1 | `20261212-170935-807d13` | 295,157 | 295,157 | same | yes | none |
| 4-long-conversation | 2 | `20261212-171117-c2506b` | 250,473 | 250,473 | same | yes | none |
| 4-long-conversation | 3 | `20261212-171312-511f22` | 207,603 | 207,603 | same | yes | none |

In all, over 12 recorded sessions: ≈ 2,443,366 tokens sent, ≈ 2,443,366 with the change, same. Every record verifies. Evidence lost: none.

### Live run

Over the 4 tasks both runs ran unchanged.

|  | Baseline | With the change |
| --- | --- | --- |
| Pass rate (verified) | 12 of 12 (100%) | 10 of 12 (83%) |
| Cost per verified task | 0.009937 USD (notional) | 0.012357 USD (notional) |
| Tokens | 1,677,593 | 2,142,563 |
| Tokens per verified task | 139,799 | 214,256 |
| Harness errors (trials) | 0 | 0 |
| Timeouts (trials) | 0 | 0 |
| Tool errors (results) | 23 | 20 |
| Permission level (sessions) | yolo | yolo |
| Tool outputs summarised | 0 | 0 |
| Masking batches | 0 | 0 |
| History summaries | 0 | 0 |
| Stored output searches | 0 | 0 |
| Calls denied | 0 | 0 |
| Fewest trials of a task | 3 | 3 |

### Decision: not enough evidence

- no tool output was summarised
- pass rate down: 100% → 83%
- cost per verified task did not fall: 0.009937 USD (notional) → 0.012357 USD (notional)

<details><summary>The side-by-side (<code>qm eval compare</code>)</summary>

### Evaluation comparison: baseline → summarisers

|  | Baseline | Candidate |
| --- | --- | --- |
| Run | `20261212-170054-edbecc` (baseline) | `20261212-170220-13d056` (summarisers) |
| Model | codex/gpt-5.6-luna | codex/gpt-5.6-luna |
| Harness | 0.4.8 (25ee34e) | 0.4.8 (25ee34e) |
| Started | 2026-12-12T17:00:54.232Z | 2026-12-12T17:02:20.626Z |
| Trials per task | 3 | 3 |
| Settings set | none | summarisers=\["bun-test","tsc","collapse"\] |
| Suite | `evals/token-efficiency/tasks` | `evals/token-efficiency/tasks` |
| run.json | `<QM_HOME>/evals\runs\20261212-170054-edbecc/run.json` | `<QM_HOME>/evals\runs\20261212-170220-13d056/run.json` |

#### Total

Over the 4 tasks both runs ran unchanged.

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Completion rate | 12 of 12 (100%) | 10 of 12 (83%) | −17 points |
| Failed | 0 | 0 | same |
| False claim | 0 | 1 | +1 |
| Regression | 0 | 1 | +1 |
| Timeout | 0 | 0 | same |
| Error | 0 | 0 | same |
| Median time | 61.6 s | 64.1 s | +2.6 s (+4%) |
| Tokens | 1,677,593 | 2,142,563 | +464,970 (+28%) |
| Tokens per completed task | 139,799 | 214,256 | +74,457 (+53%) |
| Cost (codex, USD, notional) | 0.12 USD (notional) | 0.12 USD (notional) | +0.0043 USD (notional) (+4%) |
| Cost per completed task (codex, USD, notional) | 0.0099 USD (notional) | 0.01 USD (notional) | +0.0024 USD (notional) (+24%) |
| Requests | 166 | 183 | +17 (+10%) |
| Cache read tokens | 1,319,424 | 1,808,896 | +489,472 (+37%) |
| Prompt tokens read from cache | 80% | 85% | +6 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 251 | 250 | −1 (−0%) |
| Tool call arguments (characters) | 46,767 (about 11,692 tokens) | 44,227 (about 11,057 tokens) | −2,540 (−5%) |
| Tool errors | 23 | 20 | −3 (−13%) |
| Tool calls retried after an error | 10 | 6 | −4 (−40%) |
| Requests retried | 0 | 0 | same |

#### Per task

| Task | Baseline | Candidate | Completion |
| --- | --- | --- | --- |
| 1-noisy-tests | completed, completed, completed | completed, false claim, completed | 3 of 3 (100%) → 2 of 3 (67%) (−33 points) |
| 2-repeated-reads | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 3-edits | completed, completed, completed | completed, completed, regression | 3 of 3 (100%) → 2 of 3 (67%) (−33 points) |
| 4-long-conversation | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |

##### 1-noisy-tests

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, false claim, completed |  |
| Completion rate | 3 of 3 (100%) | 2 of 3 (67%) | −33 points |
| Median time | 55.0 s | 53.9 s | −1.1 s (−2%) |
| Tokens | 530,586 | 453,686 | −76,900 (−14%) |
| Tokens per completed task | 176,862 | 226,843 | +49,981 (+28%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.03 USD (notional) | −0.0030 USD (notional) (−9%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | +0.0040 USD (notional) (+36%) |
| Requests | 34 | 37 | +3 (+9%) |
| Cache read tokens | 430,080 | 361,600 | −68,480 (−16%) |
| Prompt tokens read from cache | 82% | 80% | −1 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 46 | 51 | +5 (+11%) |
| Tool call arguments (characters) | 8,204 (about 2,051 tokens) | 7,722 (about 1,931 tokens) | −482 (−6%) |
| Tool errors | 4 | 4 | same |
| Tool calls retried after an error | 2 | 2 | same |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.0 s; 161,450 tokens; 0.0099 USD (notional); record `20261212-170055-df2451`
- Baseline #2: **completed** (verified); 52.9 s; 183,937 tokens; 0.01 USD (notional); record `20261212-170151-98e50a`
- Baseline #3: **completed** (verified); 61.6 s; 185,199 tokens; 0.01 USD (notional); record `20261212-170243-29c47f`
- Candidate #1: **completed** (verified); 48.2 s; 92,013 tokens; 0.0073 USD (notional); record `20261212-170222-5aa3dc`
- Candidate #2: **false claim** (the model ended its turn, not verified: task failed (already failing at start)); 53.9 s; 150,885 tokens; 0.0086 USD (notional); record `20261212-170310-e6f63b`
- Candidate #3: **completed** (verified); 70.4 s; 210,788 tokens; 0.01 USD (notional); record `20261212-170404-dddccd`

##### 2-repeated-reads

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 61.5 s | 65.6 s | +4.0 s (+7%) |
| Tokens | 636,218 | 1,168,346 | +532,128 (+84%) |
| Tokens per completed task | 212,073 | 389,449 | +177,376 (+84%) |
| Cost (codex, USD, notional) | 0.04 USD (notional) | 0.05 USD (notional) | +0.01 USD (notional) (+35%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.02 USD (notional) | +0.0041 USD (notional) (+35%) |
| Requests | 36 | 51 | +15 (+42%) |
| Cache read tokens | 532,480 | 1,055,616 | +523,136 (+98%) |
| Prompt tokens read from cache | 84% | 91% | +6 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 52 | 57 | +5 (+10%) |
| Tool call arguments (characters) | 8,063 (about 2,016 tokens) | 7,538 (about 1,885 tokens) | −525 (−7%) |
| Tool errors | 6 | 4 | −2 (−33%) |
| Tool calls retried after an error | 3 | 0 | −3 (−100%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.8 s; 255,895 tokens; 0.01 USD (notional); record `20261212-170345-b844c1`
- Baseline #2: **completed** (verified); 64.3 s; 221,390 tokens; 0.01 USD (notional); record `20261212-170441-150761`
- Baseline #3: **completed** (verified); 61.5 s; 158,933 tokens; 0.01 USD (notional); record `20261212-170545-2ef434`
- Candidate #1: **completed** (verified); 76.6 s; 412,754 tokens; 0.02 USD (notional); record `20261212-170519-27e1d8`
- Candidate #2: **completed** (verified); 57.5 s; 339,342 tokens; 0.02 USD (notional); record `20261212-170631-685b9e`
- Candidate #3: **completed** (verified); 65.6 s; 416,250 tokens; 0.02 USD (notional); record `20261212-170728-f7a763`

##### 3-edits

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, regression |  |
| Completion rate | 3 of 3 (100%) | 2 of 3 (67%) | −33 points |
| Median time | 55.8 s | 50.7 s | −5.1 s (−9%) |
| Tokens | 156,538 | 202,354 | +45,816 (+29%) |
| Tokens per completed task | 52,179 | 101,177 | +48,998 (+94%) |
| Cost (codex, USD, notional) | 0.02 USD (notional) | 0.02 USD (notional) | +0.0023 USD (notional) (+14%) |
| Cost per completed task (codex, USD, notional) | 0.0055 USD (notional) | 0.0094 USD (notional) | +0.0039 USD (notional) (+71%) |
| Requests | 34 | 39 | +5 (+15%) |
| Cache read tokens | 109,696 | 146,944 | +37,248 (+34%) |
| Prompt tokens read from cache | 72% | 74% | +2 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 79 | 73 | −6 (−8%) |
| Tool call arguments (characters) | 11,157 (about 2,790 tokens) | 10,740 (about 2,685 tokens) | −417 (−4%) |
| Tool errors | 8 | 6 | −2 (−25%) |
| Tool calls retried after an error | 5 | 3 | −2 (−40%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 61.6 s; 49,729 tokens; 0.0064 USD (notional); record `20261212-170647-43838a`
- Baseline #2: **completed** (verified); 55.8 s; 57,556 tokens; 0.0047 USD (notional); record `20261212-170748-0cca17`
- Baseline #3: **completed** (verified); 51.4 s; 49,253 tokens; 0.0054 USD (notional); record `20261212-170844-085923`
- Candidate #1: **completed** (verified); 50.7 s; 62,531 tokens; 0.0061 USD (notional); record `20261212-170834-9f96af`
- Candidate #2: **completed** (verified); 50.3 s; 51,198 tokens; 0.0060 USD (notional); record `20261212-170924-5245d8`
- Candidate #3: **regression** (passing at the revision, now not: typecheck failed (new)); 62.7 s; 88,625 tokens; 0.0066 USD (notional); record `20261212-171015-d0c0cf`

##### 4-long-conversation

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 101.8 s | 84.7 s | −17.1 s (−17%) |
| Tokens | 354,251 | 318,177 | −36,074 (−10%) |
| Tokens per completed task | 118,084 | 106,059 | −12,025 (−10%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.03 USD (notional) | −0.0072 USD (notional) (−21%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.0090 USD (notional) | −0.0024 USD (notional) (−21%) |
| Requests | 62 | 56 | −6 (−10%) |
| Cache read tokens | 247,168 | 244,736 | −2,432 (−1%) |
| Prompt tokens read from cache | 71% | 79% | +7 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 74 | 69 | −5 (−7%) |
| Tool call arguments (characters) | 19,343 (about 4,836 tokens) | 18,227 (about 4,557 tokens) | −1,116 (−6%) |
| Tool errors | 5 | 6 | +1 (+20%) |
| Tool calls retried after an error | 0 | 1 | +1 |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 101.8 s; 127,240 tokens; 0.01 USD (notional); record `20261212-170935-807d13`
- Baseline #2: **completed** (verified); 114.9 s; 124,574 tokens; 0.01 USD (notional); record `20261212-171117-c2506b`
- Baseline #3: **completed** (verified); 81.4 s; 102,437 tokens; 0.0087 USD (notional); record `20261212-171312-511f22`
- Candidate #1: **completed** (verified); 84.7 s; 110,676 tokens; 0.0096 USD (notional); record `20261212-171118-05abf8`
- Candidate #2: **completed** (verified); 92.5 s; 118,964 tokens; 0.0090 USD (notional); record `20261212-171242-5bce17`
- Candidate #3: **completed** (verified); 69.9 s; 88,537 tokens; 0.0083 USD (notional); record `20261212-171415-eac4ea`

</details>

## Masking old tool outputs (ADR-0020)

- Switched on by `--set masking.on=true --set masking.contextShare=0.3 --set masking.keep=4 --set contextCap=0.1 --set handoff.contextShare=null`.
- Replay estimate: `qm replay <session> --mask 0.3 --keep 4`, with the recorded context limit capped at 0.1 as `contextCap` caps it live (`qm replay` has no flag for that, and measures against the whole limit).
- No evidence lost means: what the change leaves out of the context stays one call away, by a reference to its stored output, and replay verifies.

### Replay estimate

| Task | Trial | Session | Tokens sent (≈) | With the change (≈) | Difference | Verified | Masking batches | Evidence lost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1-noisy-tests | 1 | `20261212-170055-df2451` | 200,528 | 105,704 | −94,824 (−47.3%) | yes | 1 | n/a |
| 1-noisy-tests | 2 | `20261212-170151-98e50a` | 232,825 | 122,197 | −110,628 (−47.5%) | yes | 1 | n/a |
| 1-noisy-tests | 3 | `20261212-170243-29c47f` | 238,845 | 156,753 | −82,092 (−34.4%) | yes | 3 | n/a |
| 2-repeated-reads | 1 | `20261212-170345-b844c1` | 253,913 | 123,380 | −130,533 (−51.4%) | yes | 2 | n/a |
| 2-repeated-reads | 2 | `20261212-170441-150761` | 238,727 | 137,561 | −101,166 (−42.4%) | yes | 1 | n/a |
| 2-repeated-reads | 3 | `20261212-170545-2ef434` | 210,420 | 157,245 | −53,175 (−25.3%) | yes | 1 | n/a |
| 3-edits | 1 | `20261212-170647-43838a` | 99,123 | 99,123 | same | yes | 0 | n/a |
| 3-edits | 2 | `20261212-170748-0cca17` | 116,244 | 114,660 | −1,584 (−1.4%) | yes | 1 | n/a |
| 3-edits | 3 | `20261212-170844-085923` | 99,508 | 99,508 | same | yes | 0 | n/a |
| 4-long-conversation | 1 | `20261212-170935-807d13` | 295,157 | 282,997 | −12,160 (−4.1%) | yes | 1 | n/a |
| 4-long-conversation | 2 | `20261212-171117-c2506b` | 250,473 | 237,670 | −12,803 (−5.1%) | yes | 1 | n/a |
| 4-long-conversation | 3 | `20261212-171312-511f22` | 207,603 | 204,619 | −2,984 (−1.4%) | yes | 1 | n/a |

In all, over 12 recorded sessions: ≈ 2,443,366 tokens sent, ≈ 1,841,417 with the change, −601,949 (−24.6%). Every record verifies.

### Live run

Over the 4 tasks both runs ran unchanged.

|  | Baseline | With the change |
| --- | --- | --- |
| Pass rate (verified) | 12 of 12 (100%) | 10 of 12 (83%) |
| Cost per verified task | 0.009937 USD (notional) | 0.015488 USD (notional) |
| Tokens | 1,677,593 | 1,590,425 |
| Tokens per verified task | 139,799 | 159,043 |
| Harness errors (trials) | 0 | 0 |
| Timeouts (trials) | 0 | 0 |
| Tool errors (results) | 23 | 26 |
| Permission level (sessions) | yolo | yolo |
| Tool outputs summarised | 0 | 0 |
| Masking batches | 0 | 30 |
| History summaries | 0 | 0 |
| Stored output searches | 0 | 0 |
| Calls denied | 0 | 0 |
| Fewest trials of a task | 3 | 3 |

### Decision: do not adopt

- pass rate down: 100% → 83%
- cost per verified task did not fall: 0.009937 USD (notional) → 0.015488 USD (notional)

<details><summary>The side-by-side (<code>qm eval compare</code>)</summary>

### Evaluation comparison: baseline → masking

|  | Baseline | Candidate |
| --- | --- | --- |
| Run | `20261212-170054-edbecc` (baseline) | `20261212-171524-d8a0ab` (masking) |
| Model | codex/gpt-5.6-luna | codex/gpt-5.6-luna |
| Harness | 0.4.8 (25ee34e) | 0.4.8 (25ee34e) |
| Started | 2026-12-12T17:00:54.232Z | 2026-12-12T17:15:24.035Z |
| Trials per task | 3 | 3 |
| Settings set | none | masking.on=true, masking.contextShare=0.3, masking.keep=4, contextCap=0.1, handoff.contextShare=null |
| Suite | `evals/token-efficiency/tasks` | `evals/token-efficiency/tasks` |
| run.json | `<QM_HOME>/evals\runs\20261212-170054-edbecc/run.json` | `<QM_HOME>/evals\runs\20261212-171524-d8a0ab/run.json` |

#### Total

Over the 4 tasks both runs ran unchanged.

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Completion rate | 12 of 12 (100%) | 10 of 12 (83%) | −17 points |
| Failed | 0 | 0 | same |
| False claim | 0 | 0 | same |
| Regression | 0 | 2 | +2 |
| Timeout | 0 | 0 | same |
| Error | 0 | 0 | same |
| Median time | 61.6 s | 64.7 s | +3.1 s (+5%) |
| Tokens | 1,677,593 | 1,590,425 | −87,168 (−5%) |
| Tokens per completed task | 139,799 | 159,043 | +19,243 (+14%) |
| Cost (codex, USD, notional) | 0.12 USD (notional) | 0.15 USD (notional) | +0.04 USD (notional) (+30%) |
| Cost per completed task (codex, USD, notional) | 0.0099 USD (notional) | 0.02 USD (notional) | +0.0056 USD (notional) (+56%) |
| Requests | 166 | 226 | +60 (+36%) |
| Cache read tokens | 1,319,424 | 1,051,392 | −268,032 (−20%) |
| Prompt tokens read from cache | 80% | 67% | −12 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 251 | 342 | +91 (+36%) |
| Tool call arguments (characters) | 46,767 (about 11,692 tokens) | 51,914 (about 12,979 tokens) | +5,147 (+11%) |
| Tool errors | 23 | 26 | +3 (+13%) |
| Tool calls retried after an error | 10 | 13 | +3 (+30%) |
| Requests retried | 0 | 0 | same |

#### Per task

| Task | Baseline | Candidate | Completion |
| --- | --- | --- | --- |
| 1-noisy-tests | completed, completed, completed | completed, regression, completed | 3 of 3 (100%) → 2 of 3 (67%) (−33 points) |
| 2-repeated-reads | completed, completed, completed | completed, completed, regression | 3 of 3 (100%) → 2 of 3 (67%) (−33 points) |
| 3-edits | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 4-long-conversation | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |

##### 1-noisy-tests

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, regression, completed |  |
| Completion rate | 3 of 3 (100%) | 2 of 3 (67%) | −33 points |
| Median time | 55.0 s | 55.0 s | same |
| Tokens | 530,586 | 649,211 | +118,625 (+22%) |
| Tokens per completed task | 176,862 | 324,606 | +147,744 (+84%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.05 USD (notional) | +0.02 USD (notional) (+54%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.03 USD (notional) | +0.01 USD (notional) (+132%) |
| Requests | 34 | 80 | +46 (+135%) |
| Cache read tokens | 430,080 | 480,000 | +49,920 (+12%) |
| Prompt tokens read from cache | 82% | 75% | −7 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 46 | 127 | +81 (+176%) |
| Tool call arguments (characters) | 8,204 (about 2,051 tokens) | 13,051 (about 3,263 tokens) | +4,847 (+59%) |
| Tool errors | 4 | 11 | +7 (+175%) |
| Tool calls retried after an error | 2 | 8 | +6 (+300%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.0 s; 161,450 tokens; 0.0099 USD (notional); record `20261212-170055-df2451`
- Baseline #2: **completed** (verified); 52.9 s; 183,937 tokens; 0.01 USD (notional); record `20261212-170151-98e50a`
- Baseline #3: **completed** (verified); 61.6 s; 185,199 tokens; 0.01 USD (notional); record `20261212-170243-29c47f`
- Candidate #1: **completed** (verified); 153.8 s; 444,108 tokens; 0.03 USD (notional); record `20261212-171525-f83bef`
- Candidate #2: **regression** (passing at the revision, now not: typecheck failed (new)); 52.4 s; 92,374 tokens; 0.0089 USD (notional); record `20261212-171759-5047a6`
- Candidate #3: **completed** (verified); 55.0 s; 112,729 tokens; 0.0097 USD (notional); record `20261212-171851-ec8a97`

##### 2-repeated-reads

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, regression |  |
| Completion rate | 3 of 3 (100%) | 2 of 3 (67%) | −33 points |
| Median time | 61.5 s | 69.2 s | +7.7 s (+12%) |
| Tokens | 636,218 | 493,994 | −142,224 (−22%) |
| Tokens per completed task | 212,073 | 246,997 | +34,924 (+16%) |
| Cost (codex, USD, notional) | 0.04 USD (notional) | 0.06 USD (notional) | +0.02 USD (notional) (+55%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.03 USD (notional) | +0.02 USD (notional) (+133%) |
| Requests | 36 | 57 | +21 (+58%) |
| Cache read tokens | 532,480 | 271,872 | −260,608 (−49%) |
| Prompt tokens read from cache | 84% | 56% | −29 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 52 | 67 | +15 (+29%) |
| Tool call arguments (characters) | 8,063 (about 2,016 tokens) | 9,300 (about 2,325 tokens) | +1,237 (+15%) |
| Tool errors | 6 | 2 | −4 (−67%) |
| Tool calls retried after an error | 3 | 0 | −3 (−100%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.8 s; 255,895 tokens; 0.01 USD (notional); record `20261212-170345-b844c1`
- Baseline #2: **completed** (verified); 64.3 s; 221,390 tokens; 0.01 USD (notional); record `20261212-170441-150761`
- Baseline #3: **completed** (verified); 61.5 s; 158,933 tokens; 0.01 USD (notional); record `20261212-170545-2ef434`
- Candidate #1: **completed** (verified); 69.2 s; 137,850 tokens; 0.01 USD (notional); record `20261212-171946-661158`
- Candidate #2: **completed** (verified); 60.1 s; 103,371 tokens; 0.01 USD (notional); record `20261212-172055-7142e3`
- Candidate #3: **regression** (passing at the revision, now not: typecheck failed (new)); 96.0 s; 252,773 tokens; 0.03 USD (notional); record `20261212-172155-5917fb`

##### 3-edits

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.8 s | 48.0 s | −7.8 s (−14%) |
| Tokens | 156,538 | 148,927 | −7,611 (−5%) |
| Tokens per completed task | 52,179 | 49,642 | −2,537 (−5%) |
| Cost (codex, USD, notional) | 0.02 USD (notional) | 0.02 USD (notional) | +0.0005 USD (notional) (+3%) |
| Cost per completed task (codex, USD, notional) | 0.0055 USD (notional) | 0.0057 USD (notional) | +0.0002 USD (notional) (+3%) |
| Requests | 34 | 33 | −1 (−3%) |
| Cache read tokens | 109,696 | 96,128 | −13,568 (−12%) |
| Prompt tokens read from cache | 72% | 67% | −6 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 79 | 73 | −6 (−8%) |
| Tool call arguments (characters) | 11,157 (about 2,790 tokens) | 10,321 (about 2,581 tokens) | −836 (−7%) |
| Tool errors | 8 | 6 | −2 (−25%) |
| Tool calls retried after an error | 5 | 3 | −2 (−40%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 61.6 s; 49,729 tokens; 0.0064 USD (notional); record `20261212-170647-43838a`
- Baseline #2: **completed** (verified); 55.8 s; 57,556 tokens; 0.0047 USD (notional); record `20261212-170748-0cca17`
- Baseline #3: **completed** (verified); 51.4 s; 49,253 tokens; 0.0054 USD (notional); record `20261212-170844-085923`
- Candidate #1: **completed** (verified); 48.0 s; 43,685 tokens; 0.0057 USD (notional); record `20261212-172331-bd37d7`
- Candidate #2: **completed** (verified); 46.7 s; 54,980 tokens; 0.0062 USD (notional); record `20261212-172419-d77ab7`
- Candidate #3: **completed** (verified); 54.8 s; 50,262 tokens; 0.0052 USD (notional); record `20261212-172506-c4b34a`

##### 4-long-conversation

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 101.8 s | 91.7 s | −10.1 s (−10%) |
| Tokens | 354,251 | 298,293 | −55,958 (−16%) |
| Tokens per completed task | 118,084 | 99,431 | −18,653 (−16%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.03 USD (notional) | −0.0025 USD (notional) (−7%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | −0.0008 USD (notional) (−7%) |
| Requests | 62 | 56 | −6 (−10%) |
| Cache read tokens | 247,168 | 203,392 | −43,776 (−18%) |
| Prompt tokens read from cache | 71% | 70% | −1 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 74 | 75 | +1 (+1%) |
| Tool call arguments (characters) | 19,343 (about 4,836 tokens) | 19,242 (about 4,811 tokens) | −101 (−1%) |
| Tool errors | 5 | 7 | +2 (+40%) |
| Tool calls retried after an error | 0 | 2 | +2 |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 101.8 s; 127,240 tokens; 0.01 USD (notional); record `20261212-170935-807d13`
- Baseline #2: **completed** (verified); 114.9 s; 124,574 tokens; 0.01 USD (notional); record `20261212-171117-c2506b`
- Baseline #3: **completed** (verified); 81.4 s; 102,437 tokens; 0.0087 USD (notional); record `20261212-171312-511f22`
- Candidate #1: **completed** (verified); 91.7 s; 100,931 tokens; 0.0098 USD (notional); record `20261212-172601-67758b`
- Candidate #2: **completed** (verified); 97.0 s; 96,447 tokens; 0.01 USD (notional); record `20261212-172733-2bc847`
- Candidate #3: **completed** (verified); 91.4 s; 100,915 tokens; 0.0092 USD (notional); record `20261212-172910-b059a0`

</details>

## The result\_search tool

- Switched on by `--set tools.result_search=true`.
- Replay estimate: none: it changes what the model can do, not what a recorded request holds: live runs only.
- No evidence lost means: it takes nothing out of a tool result.

### Live run

Over the 4 tasks both runs ran unchanged.

|  | Baseline | With the change |
| --- | --- | --- |
| Pass rate (verified) | 12 of 12 (100%) | 12 of 12 (100%) |
| Cost per verified task | 0.009937 USD (notional) | 0.010394 USD (notional) |
| Tokens | 1,677,593 | 2,087,995 |
| Tokens per verified task | 139,799 | 174,000 |
| Harness errors (trials) | 0 | 0 |
| Timeouts (trials) | 0 | 0 |
| Tool errors (results) | 23 | 22 |
| Permission level (sessions) | yolo | yolo |
| Tool outputs summarised | 0 | 0 |
| Masking batches | 0 | 0 |
| History summaries | 0 | 0 |
| Stored output searches | 0 | 4 |
| Calls denied | 0 | 0 |
| Fewest trials of a task | 3 | 3 |

### Decision: do not adopt

- cost per verified task did not fall: 0.009937 USD (notional) → 0.010394 USD (notional)

<details><summary>The side-by-side (<code>qm eval compare</code>)</summary>

### Evaluation comparison: baseline → result-search

|  | Baseline | Candidate |
| --- | --- | --- |
| Run | `20261212-170054-edbecc` (baseline) | `20261212-170220-e3c5fc` (result-search) |
| Model | codex/gpt-5.6-luna | codex/gpt-5.6-luna |
| Harness | 0.4.8 (25ee34e) | 0.4.8 (25ee34e) |
| Started | 2026-12-12T17:00:54.232Z | 2026-12-12T17:02:20.586Z |
| Trials per task | 3 | 3 |
| Settings set | none | tools.result\_search=true |
| Suite | `evals/token-efficiency/tasks` | `evals/token-efficiency/tasks` |
| run.json | `<QM_HOME>/evals\runs\20261212-170054-edbecc/run.json` | `<QM_HOME>/evals\runs\20261212-170220-e3c5fc/run.json` |

#### Total

Over the 4 tasks both runs ran unchanged.

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Completion rate | 12 of 12 (100%) | 12 of 12 (100%) | same |
| Failed | 0 | 0 | same |
| False claim | 0 | 0 | same |
| Regression | 0 | 0 | same |
| Timeout | 0 | 0 | same |
| Error | 0 | 0 | same |
| Median time | 61.6 s | 59.3 s | −2.2 s (−4%) |
| Tokens | 1,677,593 | 2,087,995 | +410,402 (+24%) |
| Tokens per completed task | 139,799 | 174,000 | +34,200 (+24%) |
| Cost (codex, USD, notional) | 0.12 USD (notional) | 0.12 USD (notional) | +0.0055 USD (notional) (+5%) |
| Cost per completed task (codex, USD, notional) | 0.0099 USD (notional) | 0.01 USD (notional) | +0.0005 USD (notional) (+5%) |
| Requests | 166 | 170 | +4 (+2%) |
| Cache read tokens | 1,319,424 | 1,738,752 | +419,328 (+32%) |
| Prompt tokens read from cache | 80% | 84% | +4 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 9,387 (about 2,347 tokens) | +516 (+6%) |
| Tool calls | 251 | 251 | same |
| Tool call arguments (characters) | 46,767 (about 11,692 tokens) | 43,529 (about 10,883 tokens) | −3,238 (−7%) |
| Tool errors | 23 | 22 | −1 (−4%) |
| Tool calls retried after an error | 10 | 11 | +1 (+10%) |
| Requests retried | 0 | 0 | same |

#### Per task

| Task | Baseline | Candidate | Completion |
| --- | --- | --- | --- |
| 1-noisy-tests | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 2-repeated-reads | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 3-edits | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 4-long-conversation | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |

##### 1-noisy-tests

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.0 s | 59.2 s | +4.2 s (+8%) |
| Tokens | 530,586 | 516,984 | −13,602 (−3%) |
| Tokens per completed task | 176,862 | 172,328 | −4,534 (−3%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.04 USD (notional) | +0.0032 USD (notional) (+10%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | +0.0011 USD (notional) (+10%) |
| Requests | 34 | 39 | +5 (+15%) |
| Cache read tokens | 430,080 | 395,904 | −34,176 (−8%) |
| Prompt tokens read from cache | 82% | 77% | −5 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 9,387 (about 2,347 tokens) | +516 (+6%) |
| Tool calls | 46 | 53 | +7 (+15%) |
| Tool call arguments (characters) | 8,204 (about 2,051 tokens) | 7,231 (about 1,808 tokens) | −973 (−12%) |
| Tool errors | 4 | 8 | +4 (+100%) |
| Tool calls retried after an error | 2 | 5 | +3 (+150%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.0 s; 161,450 tokens; 0.0099 USD (notional); record `20261212-170055-df2451`
- Baseline #2: **completed** (verified); 52.9 s; 183,937 tokens; 0.01 USD (notional); record `20261212-170151-98e50a`
- Baseline #3: **completed** (verified); 61.6 s; 185,199 tokens; 0.01 USD (notional); record `20261212-170243-29c47f`
- Candidate #1: **completed** (verified); 51.6 s; 179,854 tokens; 0.01 USD (notional); record `20261212-170222-f112f6`
- Candidate #2: **completed** (verified); 59.5 s; 136,945 tokens; 0.01 USD (notional); record `20261212-170315-079b27`
- Candidate #3: **completed** (verified); 59.2 s; 200,185 tokens; 0.01 USD (notional); record `20261212-170413-6560f0`

##### 2-repeated-reads

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 61.5 s | 68.7 s | +7.1 s (+12%) |
| Tokens | 636,218 | 1,081,404 | +445,186 (+70%) |
| Tokens per completed task | 212,073 | 360,468 | +148,395 (+70%) |
| Cost (codex, USD, notional) | 0.04 USD (notional) | 0.05 USD (notional) | +0.01 USD (notional) (+33%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.02 USD (notional) | +0.0039 USD (notional) (+33%) |
| Requests | 36 | 42 | +6 (+17%) |
| Cache read tokens | 532,480 | 962,048 | +429,568 (+81%) |
| Prompt tokens read from cache | 84% | 89% | +5 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 9,387 (about 2,347 tokens) | +516 (+6%) |
| Tool calls | 52 | 61 | +9 (+17%) |
| Tool call arguments (characters) | 8,063 (about 2,016 tokens) | 7,586 (about 1,897 tokens) | −477 (−6%) |
| Tool errors | 6 | 5 | −1 (−17%) |
| Tool calls retried after an error | 3 | 3 | same |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.8 s; 255,895 tokens; 0.01 USD (notional); record `20261212-170345-b844c1`
- Baseline #2: **completed** (verified); 64.3 s; 221,390 tokens; 0.01 USD (notional); record `20261212-170441-150761`
- Baseline #3: **completed** (verified); 61.5 s; 158,933 tokens; 0.01 USD (notional); record `20261212-170545-2ef434`
- Candidate #1: **completed** (verified); 73.9 s; 276,535 tokens; 0.01 USD (notional); record `20261212-170512-f6c17b`
- Candidate #2: **completed** (verified); 54.4 s; 432,632 tokens; 0.02 USD (notional); record `20261212-170626-c2f8c2`
- Candidate #3: **completed** (verified); 68.7 s; 372,237 tokens; 0.02 USD (notional); record `20261212-170721-e226f4`

##### 3-edits

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.8 s | 50.0 s | −5.8 s (−10%) |
| Tokens | 156,538 | 149,423 | −7,115 (−5%) |
| Tokens per completed task | 52,179 | 49,808 | −2,372 (−5%) |
| Cost (codex, USD, notional) | 0.02 USD (notional) | 0.02 USD (notional) | −0.0004 USD (notional) (−3%) |
| Cost per completed task (codex, USD, notional) | 0.0055 USD (notional) | 0.0054 USD (notional) | −0.0001 USD (notional) (−3%) |
| Requests | 34 | 34 | same |
| Cache read tokens | 109,696 | 100,864 | −8,832 (−8%) |
| Prompt tokens read from cache | 72% | 70% | −3 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 9,387 (about 2,347 tokens) | +516 (+6%) |
| Tool calls | 79 | 69 | −10 (−13%) |
| Tool call arguments (characters) | 11,157 (about 2,790 tokens) | 10,040 (about 2,510 tokens) | −1,117 (−10%) |
| Tool errors | 8 | 5 | −3 (−38%) |
| Tool calls retried after an error | 5 | 3 | −2 (−40%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 61.6 s; 49,729 tokens; 0.0064 USD (notional); record `20261212-170647-43838a`
- Baseline #2: **completed** (verified); 55.8 s; 57,556 tokens; 0.0047 USD (notional); record `20261212-170748-0cca17`
- Baseline #3: **completed** (verified); 51.4 s; 49,253 tokens; 0.0054 USD (notional); record `20261212-170844-085923`
- Candidate #1: **completed** (verified); 40.3 s; 39,508 tokens; 0.0050 USD (notional); record `20261212-170829-e5de85`
- Candidate #2: **completed** (verified); 50.0 s; 49,647 tokens; 0.0053 USD (notional); record `20261212-170909-11650d`
- Candidate #3: **completed** (verified); 58.7 s; 60,268 tokens; 0.0058 USD (notional); record `20261212-170959-0a8b7a`

##### 4-long-conversation

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 101.8 s | 86.8 s | −15.0 s (−15%) |
| Tokens | 354,251 | 340,184 | −14,067 (−4%) |
| Tokens per completed task | 118,084 | 113,395 | −4,689 (−4%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.03 USD (notional) | −0.0089 USD (notional) (−26%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.0084 USD (notional) | −0.0030 USD (notional) (−26%) |
| Requests | 62 | 55 | −7 (−11%) |
| Cache read tokens | 247,168 | 279,936 | +32,768 (+13%) |
| Prompt tokens read from cache | 71% | 84% | +13 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 9,387 (about 2,347 tokens) | +516 (+6%) |
| Tool calls | 74 | 68 | −6 (−8%) |
| Tool call arguments (characters) | 19,343 (about 4,836 tokens) | 18,672 (about 4,668 tokens) | −671 (−3%) |
| Tool errors | 5 | 4 | −1 (−20%) |
| Tool calls retried after an error | 0 | 0 | same |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 101.8 s; 127,240 tokens; 0.01 USD (notional); record `20261212-170935-807d13`
- Baseline #2: **completed** (verified); 114.9 s; 124,574 tokens; 0.01 USD (notional); record `20261212-171117-c2506b`
- Baseline #3: **completed** (verified); 81.4 s; 102,437 tokens; 0.0087 USD (notional); record `20261212-171312-511f22`
- Candidate #1: **completed** (verified); 98.0 s; 133,230 tokens; 0.01 USD (notional); record `20261212-171058-d00bfa`
- Candidate #2: **completed** (verified); 86.8 s; 109,224 tokens; 0.0079 USD (notional); record `20261212-171236-1932a8`
- Candidate #3: **completed** (verified); 75.1 s; 97,730 tokens; 0.0072 USD (notional); record `20261212-171403-1fd825`

</details>

## Tool interface: short

- Switched on by `--set tools.interface=short`.
- Replay estimate: none: the tool definitions depend on the session. The live comparison measures their size from each session record.
- No evidence lost means: it takes nothing out of a tool result.

### Live run

Over the 4 tasks both runs ran unchanged.

|  | Baseline | With the change |
| --- | --- | --- |
| Pass rate (verified) | 12 of 12 (100%) | 12 of 12 (100%) |
| Cost per verified task | 0.009937 USD (notional) | 0.009625 USD (notional) |
| Tokens | 1,677,593 | 1,675,894 |
| Tokens per verified task | 139,799 | 139,658 |
| Harness errors (trials) | 0 | 0 |
| Timeouts (trials) | 0 | 0 |
| Tool errors (results) | 23 | 28 |
| Permission level (sessions) | yolo | yolo |
| Tool outputs summarised | 0 | 0 |
| Masking batches | 0 | 0 |
| History summaries | 0 | 0 |
| Stored output searches | 0 | 0 |
| Calls denied | 0 | 0 |
| Fewest trials of a task | 3 | 3 |

### Decision: adopt

- cost per verified task fell 3% with the pass rate unchanged, no evidence lost and no permission changed

<details><summary>The side-by-side (<code>qm eval compare</code>)</summary>

### Evaluation comparison: baseline → interface-short

|  | Baseline | Candidate |
| --- | --- | --- |
| Run | `20261212-170054-edbecc` (baseline) | `20261212-171517-63e5aa` (interface-short) |
| Model | codex/gpt-5.6-luna | codex/gpt-5.6-luna |
| Harness | 0.4.8 (25ee34e) | 0.4.8 (25ee34e) |
| Started | 2026-12-12T17:00:54.232Z | 2026-12-12T17:15:17.243Z |
| Trials per task | 3 | 3 |
| Settings set | none | tools.interface="short" |
| Suite | `evals/token-efficiency/tasks` | `evals/token-efficiency/tasks` |
| run.json | `<QM_HOME>/evals\runs\20261212-170054-edbecc/run.json` | `<QM_HOME>/evals\runs\20261212-171517-63e5aa/run.json` |

#### Total

Over the 4 tasks both runs ran unchanged.

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Completion rate | 12 of 12 (100%) | 12 of 12 (100%) | same |
| Failed | 0 | 0 | same |
| False claim | 0 | 0 | same |
| Regression | 0 | 0 | same |
| Timeout | 0 | 0 | same |
| Error | 0 | 0 | same |
| Median time | 61.6 s | 55.7 s | −5.9 s (−10%) |
| Tokens | 1,677,593 | 1,675,894 | −1,699 (−0%) |
| Tokens per completed task | 139,799 | 139,658 | −142 (−0%) |
| Cost (codex, USD, notional) | 0.12 USD (notional) | 0.12 USD (notional) | −0.0037 USD (notional) (−3%) |
| Cost per completed task (codex, USD, notional) | 0.0099 USD (notional) | 0.0096 USD (notional) | −0.0003 USD (notional) (−3%) |
| Requests | 166 | 185 | +19 (+11%) |
| Cache read tokens | 1,319,424 | 1,330,048 | +10,624 (+1%) |
| Prompt tokens read from cache | 80% | 80% | +1 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 7,595 (about 1,899 tokens) | −1,276 (−14%) |
| Tool calls | 251 | 262 | +11 (+4%) |
| Tool call arguments (characters) | 46,767 (about 11,692 tokens) | 42,180 (about 10,545 tokens) | −4,587 (−10%) |
| Tool errors | 23 | 28 | +5 (+22%) |
| Tool calls retried after an error | 10 | 13 | +3 (+30%) |
| Requests retried | 0 | 0 | same |

#### Per task

| Task | Baseline | Candidate | Completion |
| --- | --- | --- | --- |
| 1-noisy-tests | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 2-repeated-reads | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 3-edits | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 4-long-conversation | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |

##### 1-noisy-tests

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.0 s | 46.6 s | −8.4 s (−15%) |
| Tokens | 530,586 | 404,267 | −126,319 (−24%) |
| Tokens per completed task | 176,862 | 134,756 | −42,106 (−24%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.03 USD (notional) | −0.0058 USD (notional) (−18%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.0091 USD (notional) | −0.0019 USD (notional) (−18%) |
| Requests | 34 | 37 | +3 (+9%) |
| Cache read tokens | 430,080 | 314,752 | −115,328 (−27%) |
| Prompt tokens read from cache | 82% | 78% | −3 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 7,595 (about 1,899 tokens) | −1,276 (−14%) |
| Tool calls | 46 | 51 | +5 (+11%) |
| Tool call arguments (characters) | 8,204 (about 2,051 tokens) | 4,941 (about 1,236 tokens) | −3,263 (−40%) |
| Tool errors | 4 | 7 | +3 (+75%) |
| Tool calls retried after an error | 2 | 6 | +4 (+200%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.0 s; 161,450 tokens; 0.0099 USD (notional); record `20261212-170055-df2451`
- Baseline #2: **completed** (verified); 52.9 s; 183,937 tokens; 0.01 USD (notional); record `20261212-170151-98e50a`
- Baseline #3: **completed** (verified); 61.6 s; 185,199 tokens; 0.01 USD (notional); record `20261212-170243-29c47f`
- Candidate #1: **completed** (verified); 46.6 s; 117,573 tokens; 0.0091 USD (notional); record `20261212-171518-2f75f6`
- Candidate #2: **completed** (verified); 35.6 s; 112,922 tokens; 0.0074 USD (notional); record `20261212-171605-ee932f`
- Candidate #3: **completed** (verified); 56.9 s; 173,772 tokens; 0.01 USD (notional); record `20261212-171640-b0edde`

##### 2-repeated-reads

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 61.5 s | 55.7 s | −5.8 s (−9%) |
| Tokens | 636,218 | 741,695 | +105,477 (+17%) |
| Tokens per completed task | 212,073 | 247,232 | +35,159 (+17%) |
| Cost (codex, USD, notional) | 0.04 USD (notional) | 0.04 USD (notional) | +0.0006 USD (notional) (+2%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | +0.0002 USD (notional) (+2%) |
| Requests | 36 | 44 | +8 (+22%) |
| Cache read tokens | 532,480 | 643,712 | +111,232 (+21%) |
| Prompt tokens read from cache | 84% | 87% | +3 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 7,595 (about 1,899 tokens) | −1,276 (−14%) |
| Tool calls | 52 | 52 | same |
| Tool call arguments (characters) | 8,063 (about 2,016 tokens) | 7,060 (about 1,765 tokens) | −1,003 (−12%) |
| Tool errors | 6 | 4 | −2 (−33%) |
| Tool calls retried after an error | 3 | 0 | −3 (−100%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.8 s; 255,895 tokens; 0.01 USD (notional); record `20261212-170345-b844c1`
- Baseline #2: **completed** (verified); 64.3 s; 221,390 tokens; 0.01 USD (notional); record `20261212-170441-150761`
- Baseline #3: **completed** (verified); 61.5 s; 158,933 tokens; 0.01 USD (notional); record `20261212-170545-2ef434`
- Candidate #1: **completed** (verified); 66.0 s; 322,744 tokens; 0.02 USD (notional); record `20261212-171737-56940a`
- Candidate #2: **completed** (verified); 55.7 s; 330,490 tokens; 0.01 USD (notional); record `20261212-171843-1669c6`
- Candidate #3: **completed** (verified); 46.3 s; 88,461 tokens; 0.0057 USD (notional); record `20261212-171939-1c0213`

##### 3-edits

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.8 s | 51.6 s | −4.2 s (−8%) |
| Tokens | 156,538 | 158,663 | +2,125 (+1%) |
| Tokens per completed task | 52,179 | 52,888 | +708 (+1%) |
| Cost (codex, USD, notional) | 0.02 USD (notional) | 0.02 USD (notional) | +0.0005 USD (notional) (+3%) |
| Cost per completed task (codex, USD, notional) | 0.0055 USD (notional) | 0.0057 USD (notional) | +0.0002 USD (notional) (+3%) |
| Requests | 34 | 36 | +2 (+6%) |
| Cache read tokens | 109,696 | 107,136 | −2,560 (−2%) |
| Prompt tokens read from cache | 72% | 70% | −3 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 7,595 (about 1,899 tokens) | −1,276 (−14%) |
| Tool calls | 79 | 81 | +2 (+3%) |
| Tool call arguments (characters) | 11,157 (about 2,790 tokens) | 9,754 (about 2,439 tokens) | −1,403 (−13%) |
| Tool errors | 8 | 7 | −1 (−13%) |
| Tool calls retried after an error | 5 | 4 | −1 (−20%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 61.6 s; 49,729 tokens; 0.0064 USD (notional); record `20261212-170647-43838a`
- Baseline #2: **completed** (verified); 55.8 s; 57,556 tokens; 0.0047 USD (notional); record `20261212-170748-0cca17`
- Baseline #3: **completed** (verified); 51.4 s; 49,253 tokens; 0.0054 USD (notional); record `20261212-170844-085923`
- Candidate #1: **completed** (verified); 49.3 s; 50,753 tokens; 0.0050 USD (notional); record `20261212-172025-c64885`
- Candidate #2: **completed** (verified); 55.6 s; 52,206 tokens; 0.0066 USD (notional); record `20261212-172115-85f9f5`
- Candidate #3: **completed** (verified); 51.6 s; 55,704 tokens; 0.0055 USD (notional); record `20261212-172210-9da950`

##### 4-long-conversation

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 101.8 s | 101.5 s | −0.3 s (−0%) |
| Tokens | 354,251 | 371,269 | +17,018 (+5%) |
| Tokens per completed task | 118,084 | 123,756 | +5,673 (+5%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.04 USD (notional) | +0.0010 USD (notional) (+3%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | +0.0003 USD (notional) (+3%) |
| Requests | 62 | 68 | +6 (+10%) |
| Cache read tokens | 247,168 | 264,448 | +17,280 (+7%) |
| Prompt tokens read from cache | 71% | 73% | +2 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 7,595 (about 1,899 tokens) | −1,276 (−14%) |
| Tool calls | 74 | 78 | +4 (+5%) |
| Tool call arguments (characters) | 19,343 (about 4,836 tokens) | 20,425 (about 5,107 tokens) | +1,082 (+6%) |
| Tool errors | 5 | 10 | +5 (+100%) |
| Tool calls retried after an error | 0 | 3 | +3 |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 101.8 s; 127,240 tokens; 0.01 USD (notional); record `20261212-170935-807d13`
- Baseline #2: **completed** (verified); 114.9 s; 124,574 tokens; 0.01 USD (notional); record `20261212-171117-c2506b`
- Baseline #3: **completed** (verified); 81.4 s; 102,437 tokens; 0.0087 USD (notional); record `20261212-171312-511f22`
- Candidate #1: **completed** (verified); 82.1 s; 92,741 tokens; 0.0097 USD (notional); record `20261212-172302-6043e8`
- Candidate #2: **completed** (verified); 106.2 s; 139,302 tokens; 0.01 USD (notional); record `20261212-172424-e4e75a`
- Candidate #3: **completed** (verified); 101.5 s; 139,226 tokens; 0.01 USD (notional); record `20261212-172610-4942cb`

</details>

## Tool interface: file

- Switched on by `--set tools.interface=file`.
- Replay estimate: none: the tool definitions depend on the session. The live comparison measures their size from each session record.
- No evidence lost means: it takes nothing out of a tool result.

### Live run

Over the 4 tasks both runs ran unchanged.

|  | Baseline | With the change |
| --- | --- | --- |
| Pass rate (verified) | 12 of 12 (100%) | 11 of 12 (92%) |
| Cost per verified task | 0.009937 USD (notional) | 0.010202 USD (notional) |
| Tokens | 1,677,593 | 1,775,295 |
| Tokens per verified task | 139,799 | 161,390 |
| Harness errors (trials) | 0 | 0 |
| Timeouts (trials) | 0 | 0 |
| Tool errors (results) | 23 | 19 |
| Permission level (sessions) | yolo | yolo |
| Tool outputs summarised | 0 | 0 |
| Masking batches | 0 | 0 |
| History summaries | 0 | 0 |
| Stored output searches | 0 | 0 |
| Calls denied | 0 | 0 |
| Fewest trials of a task | 3 | 3 |

### Decision: do not adopt

- pass rate down: 100% → 92%
- cost per verified task did not fall: 0.009937 USD (notional) → 0.010202 USD (notional)

<details><summary>The side-by-side (<code>qm eval compare</code>)</summary>

### Evaluation comparison: baseline → interface-file

|  | Baseline | Candidate |
| --- | --- | --- |
| Run | `20261212-170054-edbecc` (baseline) | `20261212-170220-1fe8e0` (interface-file) |
| Model | codex/gpt-5.6-luna | codex/gpt-5.6-luna |
| Harness | 0.4.8 (25ee34e) | 0.4.8 (25ee34e) |
| Started | 2026-12-12T17:00:54.232Z | 2026-12-12T17:02:20.730Z |
| Trials per task | 3 | 3 |
| Settings set | none | tools.interface="file" |
| Suite | `evals/token-efficiency/tasks` | `evals/token-efficiency/tasks` |
| run.json | `<QM_HOME>/evals\runs\20261212-170054-edbecc/run.json` | `<QM_HOME>/evals\runs\20261212-170220-1fe8e0/run.json` |

#### Total

Over the 4 tasks both runs ran unchanged.

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Completion rate | 12 of 12 (100%) | 11 of 12 (92%) | −8 points |
| Failed | 0 | 0 | same |
| False claim | 0 | 0 | same |
| Regression | 0 | 1 | +1 |
| Timeout | 0 | 0 | same |
| Error | 0 | 0 | same |
| Median time | 61.6 s | 63.2 s | +1.6 s (+3%) |
| Tokens | 1,677,593 | 1,775,295 | +97,702 (+6%) |
| Tokens per completed task | 139,799 | 161,390 | +21,591 (+15%) |
| Cost (codex, USD, notional) | 0.12 USD (notional) | 0.11 USD (notional) | −0.0070 USD (notional) (−6%) |
| Cost per completed task (codex, USD, notional) | 0.0099 USD (notional) | 0.01 USD (notional) | +0.0003 USD (notional) (+3%) |
| Requests | 166 | 178 | +12 (+7%) |
| Cache read tokens | 1,319,424 | 1,467,136 | +147,712 (+11%) |
| Prompt tokens read from cache | 80% | 84% | +4 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,666 (about 2,167 tokens) | −205 (−2%) |
| Tool calls | 251 | 251 | same |
| Tool call arguments (characters) | 46,767 (about 11,692 tokens) | 46,865 (about 11,717 tokens) | +98 (+0%) |
| Tool errors | 23 | 19 | −4 (−17%) |
| Tool calls retried after an error | 10 | 6 | −4 (−40%) |
| Requests retried | 0 | 0 | same |

#### Per task

| Task | Baseline | Candidate | Completion |
| --- | --- | --- | --- |
| 1-noisy-tests | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 2-repeated-reads | completed, completed, completed | completed, completed, regression | 3 of 3 (100%) → 2 of 3 (67%) (−33 points) |
| 3-edits | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 4-long-conversation | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |

##### 1-noisy-tests

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.0 s | 62.2 s | +7.2 s (+13%) |
| Tokens | 530,586 | 401,207 | −129,379 (−24%) |
| Tokens per completed task | 176,862 | 133,736 | −43,126 (−24%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.02 USD (notional) | −0.01 USD (notional) (−34%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.0073 USD (notional) | −0.0037 USD (notional) (−34%) |
| Requests | 34 | 38 | +4 (+12%) |
| Cache read tokens | 430,080 | 347,008 | −83,072 (−19%) |
| Prompt tokens read from cache | 82% | 87% | +6 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,666 (about 2,167 tokens) | −205 (−2%) |
| Tool calls | 46 | 49 | +3 (+7%) |
| Tool call arguments (characters) | 8,204 (about 2,051 tokens) | 7,681 (about 1,921 tokens) | −523 (−6%) |
| Tool errors | 4 | 5 | +1 (+25%) |
| Tool calls retried after an error | 2 | 3 | +1 (+50%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.0 s; 161,450 tokens; 0.0099 USD (notional); record `20261212-170055-df2451`
- Baseline #2: **completed** (verified); 52.9 s; 183,937 tokens; 0.01 USD (notional); record `20261212-170151-98e50a`
- Baseline #3: **completed** (verified); 61.6 s; 185,199 tokens; 0.01 USD (notional); record `20261212-170243-29c47f`
- Candidate #1: **completed** (verified); 62.2 s; 139,356 tokens; 0.0069 USD (notional); record `20261212-170222-15264a`
- Candidate #2: **completed** (verified); 44.9 s; 97,988 tokens; 0.0060 USD (notional); record `20261212-170324-964271`
- Candidate #3: **completed** (verified); 64.2 s; 163,863 tokens; 0.0089 USD (notional); record `20261212-170409-e940cc`

##### 2-repeated-reads

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, regression |  |
| Completion rate | 3 of 3 (100%) | 2 of 3 (67%) | −33 points |
| Median time | 61.5 s | 68.3 s | +6.8 s (+11%) |
| Tokens | 636,218 | 875,053 | +238,835 (+38%) |
| Tokens per completed task | 212,073 | 437,527 | +225,454 (+106%) |
| Cost (codex, USD, notional) | 0.04 USD (notional) | 0.04 USD (notional) | +0.0030 USD (notional) (+8%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.02 USD (notional) | +0.0074 USD (notional) (+63%) |
| Requests | 36 | 46 | +10 (+28%) |
| Cache read tokens | 532,480 | 783,488 | +251,008 (+47%) |
| Prompt tokens read from cache | 84% | 90% | +6 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,666 (about 2,167 tokens) | −205 (−2%) |
| Tool calls | 52 | 53 | +1 (+2%) |
| Tool call arguments (characters) | 8,063 (about 2,016 tokens) | 8,794 (about 2,199 tokens) | +731 (+9%) |
| Tool errors | 6 | 5 | −1 (−17%) |
| Tool calls retried after an error | 3 | 0 | −3 (−100%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.8 s; 255,895 tokens; 0.01 USD (notional); record `20261212-170345-b844c1`
- Baseline #2: **completed** (verified); 64.3 s; 221,390 tokens; 0.01 USD (notional); record `20261212-170441-150761`
- Baseline #3: **completed** (verified); 61.5 s; 158,933 tokens; 0.01 USD (notional); record `20261212-170545-2ef434`
- Candidate #1: **completed** (verified); 54.9 s; 294,876 tokens; 0.01 USD (notional); record `20261212-170513-0045d4`
- Candidate #2: **completed** (verified); 68.3 s; 307,509 tokens; 0.01 USD (notional); record `20261212-170608-174c12`
- Candidate #3: **regression** (passing at the revision, now not: typecheck failed (new)); 73.5 s; 272,668 tokens; 0.01 USD (notional); record `20261212-170716-e37725`

##### 3-edits

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.8 s | 54.9 s | −0.9 s (−2%) |
| Tokens | 156,538 | 177,775 | +21,237 (+14%) |
| Tokens per completed task | 52,179 | 59,258 | +7,079 (+14%) |
| Cost (codex, USD, notional) | 0.02 USD (notional) | 0.02 USD (notional) | +0.0039 USD (notional) (+23%) |
| Cost per completed task (codex, USD, notional) | 0.0055 USD (notional) | 0.0068 USD (notional) | +0.0013 USD (notional) (+23%) |
| Requests | 34 | 36 | +2 (+6%) |
| Cache read tokens | 109,696 | 112,256 | +2,560 (+2%) |
| Prompt tokens read from cache | 72% | 65% | −7 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,666 (about 2,167 tokens) | −205 (−2%) |
| Tool calls | 79 | 79 | same |
| Tool call arguments (characters) | 11,157 (about 2,790 tokens) | 10,955 (about 2,739 tokens) | −202 (−2%) |
| Tool errors | 8 | 6 | −2 (−25%) |
| Tool calls retried after an error | 5 | 3 | −2 (−40%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 61.6 s; 49,729 tokens; 0.0064 USD (notional); record `20261212-170647-43838a`
- Baseline #2: **completed** (verified); 55.8 s; 57,556 tokens; 0.0047 USD (notional); record `20261212-170748-0cca17`
- Baseline #3: **completed** (verified); 51.4 s; 49,253 tokens; 0.0054 USD (notional); record `20261212-170844-085923`
- Candidate #1: **completed** (verified); 50.0 s; 61,163 tokens; 0.0064 USD (notional); record `20261212-170830-7506b4`
- Candidate #2: **completed** (verified); 56.6 s; 59,386 tokens; 0.0066 USD (notional); record `20261212-170920-1a3688`
- Candidate #3: **completed** (verified); 54.9 s; 57,226 tokens; 0.0074 USD (notional); record `20261212-171016-70ad95`

##### 4-long-conversation

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 101.8 s | 87.8 s | −14.0 s (−14%) |
| Tokens | 354,251 | 321,260 | −32,991 (−9%) |
| Tokens per completed task | 118,084 | 107,087 | −10,997 (−9%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.03 USD (notional) | −0.0027 USD (notional) (−8%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | −0.0009 USD (notional) (−8%) |
| Requests | 62 | 58 | −4 (−6%) |
| Cache read tokens | 247,168 | 224,384 | −22,784 (−9%) |
| Prompt tokens read from cache | 71% | 72% | same |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,666 (about 2,167 tokens) | −205 (−2%) |
| Tool calls | 74 | 70 | −4 (−5%) |
| Tool call arguments (characters) | 19,343 (about 4,836 tokens) | 19,435 (about 4,859 tokens) | +92 (+0%) |
| Tool errors | 5 | 3 | −2 (−40%) |
| Tool calls retried after an error | 0 | 0 | same |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 101.8 s; 127,240 tokens; 0.01 USD (notional); record `20261212-170935-807d13`
- Baseline #2: **completed** (verified); 114.9 s; 124,574 tokens; 0.01 USD (notional); record `20261212-171117-c2506b`
- Baseline #3: **completed** (verified); 81.4 s; 102,437 tokens; 0.0087 USD (notional); record `20261212-171312-511f22`
- Candidate #1: **completed** (verified); 83.6 s; 103,891 tokens; 0.0084 USD (notional); record `20261212-171111-3921ad`
- Candidate #2: **completed** (verified); 108.2 s; 100,878 tokens; 0.01 USD (notional); record `20261212-171235-18fa04`
- Candidate #3: **completed** (verified); 87.8 s; 116,491 tokens; 0.01 USD (notional); record `20261212-171423-8840f8`

</details>

## History summary (compaction)

- Switched on by `--set history.summarise=true --set history.contextShare=0.3 --set history.keep=8 --set contextCap=0.1 --set handoff.contextShare=null`.
- Replay estimate: `qm replay <session> --summarise 0.3 --keep 8`, with the recorded context limit capped at 0.1 as `contextCap` caps it live (`qm replay` has no flag for that, and measures against the whole limit).
- No evidence lost means: what the change leaves out of the context stays one call away, by a reference to its stored output, and replay verifies.

### Replay estimate

| Task | Trial | Session | Tokens sent (≈) | With the change (≈) | Difference | Verified | History summaries | Evidence lost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1-noisy-tests | 1 | `20261212-170055-df2451` | 200,528 | 106,928 | −93,600 (−46.7%) | yes | 4 | n/a |
| 1-noisy-tests | 2 | `20261212-170151-98e50a` | 232,825 | 111,525 | −121,300 (−52.1%) | yes | 5 | n/a |
| 1-noisy-tests | 3 | `20261212-170243-29c47f` | 238,845 | 127,353 | −111,492 (−46.7%) | yes | 5 | n/a |
| 2-repeated-reads | 1 | `20261212-170345-b844c1` | 253,913 | 115,850 | −138,063 (−54.4%) | yes | 3 | n/a |
| 2-repeated-reads | 2 | `20261212-170441-150761` | 238,727 | 110,692 | −128,035 (−53.6%) | yes | 4 | n/a |
| 2-repeated-reads | 3 | `20261212-170545-2ef434` | 210,420 | 107,151 | −103,269 (−49.1%) | yes | 6 | n/a |
| 3-edits | 1 | `20261212-170647-43838a` | 99,123 | 61,564 | −37,559 (−37.9%) | yes | 2 | n/a |
| 3-edits | 2 | `20261212-170748-0cca17` | 116,244 | 64,956 | −51,288 (−44.1%) | yes | 3 | n/a |
| 3-edits | 3 | `20261212-170844-085923` | 99,508 | 62,181 | −37,327 (−37.5%) | yes | 3 | n/a |
| 4-long-conversation | 1 | `20261212-170935-807d13` | 295,157 | 126,494 | −168,663 (−57.1%) | yes | 5 | n/a |
| 4-long-conversation | 2 | `20261212-171117-c2506b` | 250,473 | 120,600 | −129,873 (−51.9%) | yes | 4 | n/a |
| 4-long-conversation | 3 | `20261212-171312-511f22` | 207,603 | 108,905 | −98,698 (−47.5%) | yes | 3 | n/a |

In all, over 12 recorded sessions: ≈ 2,443,366 tokens sent, ≈ 1,224,199 with the change, −1,219,167 (−49.9%). Every record verifies.

### Live run

Over the 4 tasks both runs ran unchanged.

|  | Baseline | With the change |
| --- | --- | --- |
| Pass rate (verified) | 12 of 12 (100%) | 11 of 12 (92%) |
| Cost per verified task | 0.009937 USD (notional) | 0.012621 USD (notional) |
| Tokens | 1,677,593 | 1,057,529 |
| Tokens per verified task | 139,799 | 96,139 |
| Harness errors (trials) | 0 | 0 |
| Timeouts (trials) | 0 | 0 |
| Tool errors (results) | 23 | 31 |
| Permission level (sessions) | yolo | yolo |
| Tool outputs summarised | 0 | 0 |
| Masking batches | 0 | 0 |
| History summaries | 0 | 81 |
| Stored output searches | 0 | 0 |
| Calls denied | 0 | 0 |
| Fewest trials of a task | 3 | 3 |

### Decision: do not adopt

- pass rate down: 100% → 92%
- cost per verified task did not fall: 0.009937 USD (notional) → 0.012621 USD (notional)

<details><summary>The side-by-side (<code>qm eval compare</code>)</summary>

### Evaluation comparison: baseline → history-summary

|  | Baseline | Candidate |
| --- | --- | --- |
| Run | `20261212-170054-edbecc` (baseline) | `20261212-171550-46723c` (history-summary) |
| Model | codex/gpt-5.6-luna | codex/gpt-5.6-luna |
| Harness | 0.4.8 (25ee34e) | 0.4.8 (25ee34e) |
| Started | 2026-12-12T17:00:54.232Z | 2026-12-12T17:15:50.111Z |
| Trials per task | 3 | 3 |
| Settings set | none | history.summarise=true, history.contextShare=0.3, history.keep=8, contextCap=0.1, handoff.contextShare=null |
| Suite | `evals/token-efficiency/tasks` | `evals/token-efficiency/tasks` |
| run.json | `<QM_HOME>/evals\runs\20261212-170054-edbecc/run.json` | `<QM_HOME>/evals\runs\20261212-171550-46723c/run.json` |

#### Total

Over the 4 tasks both runs ran unchanged.

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Completion rate | 12 of 12 (100%) | 11 of 12 (92%) | −8 points |
| Failed | 0 | 0 | same |
| False claim | 0 | 0 | same |
| Regression | 0 | 1 | +1 |
| Timeout | 0 | 0 | same |
| Error | 0 | 0 | same |
| Median time | 61.6 s | 58.4 s | −3.1 s (−5%) |
| Tokens | 1,677,593 | 1,057,529 | −620,064 (−37%) |
| Tokens per completed task | 139,799 | 96,139 | −43,660 (−31%) |
| Cost (codex, USD, notional) | 0.12 USD (notional) | 0.14 USD (notional) | +0.02 USD (notional) (+16%) |
| Cost per completed task (codex, USD, notional) | 0.0099 USD (notional) | 0.01 USD (notional) | +0.0027 USD (notional) (+27%) |
| Requests | 166 | 195 | +29 (+17%) |
| Cache read tokens | 1,319,424 | 519,680 | −799,744 (−61%) |
| Prompt tokens read from cache | 80% | 50% | −30 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 251 | 290 | +39 (+16%) |
| Tool call arguments (characters) | 46,767 (about 11,692 tokens) | 44,449 (about 11,113 tokens) | −2,318 (−5%) |
| Tool errors | 23 | 31 | +8 (+35%) |
| Tool calls retried after an error | 10 | 15 | +5 (+50%) |
| Requests retried | 0 | 0 | same |

#### Per task

| Task | Baseline | Candidate | Completion |
| --- | --- | --- | --- |
| 1-noisy-tests | completed, completed, completed | regression, completed, completed | 3 of 3 (100%) → 2 of 3 (67%) (−33 points) |
| 2-repeated-reads | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 3-edits | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 4-long-conversation | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |

##### 1-noisy-tests

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | regression, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 2 of 3 (67%) | −33 points |
| Median time | 55.0 s | 58.4 s | +3.4 s (+6%) |
| Tokens | 530,586 | 299,727 | −230,859 (−44%) |
| Tokens per completed task | 176,862 | 149,864 | −26,999 (−15%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.04 USD (notional) | +0.0098 USD (notional) (+30%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.02 USD (notional) | +0.01 USD (notional) (+95%) |
| Requests | 34 | 46 | +12 (+35%) |
| Cache read tokens | 430,080 | 119,552 | −310,528 (−72%) |
| Prompt tokens read from cache | 82% | 40% | −41 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 46 | 60 | +14 (+30%) |
| Tool call arguments (characters) | 8,204 (about 2,051 tokens) | 7,933 (about 1,984 tokens) | −271 (−3%) |
| Tool errors | 4 | 9 | +5 (+125%) |
| Tool calls retried after an error | 2 | 5 | +3 (+150%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.0 s; 161,450 tokens; 0.0099 USD (notional); record `20261212-170055-df2451`
- Baseline #2: **completed** (verified); 52.9 s; 183,937 tokens; 0.01 USD (notional); record `20261212-170151-98e50a`
- Baseline #3: **completed** (verified); 61.6 s; 185,199 tokens; 0.01 USD (notional); record `20261212-170243-29c47f`
- Candidate #1: **regression** (passing at the revision, now not: typecheck failed (new)); 48.3 s; 100,197 tokens; 0.01 USD (notional); record `20261212-171551-2c24d1`
- Candidate #2: **completed** (verified); 58.5 s; 92,569 tokens; 0.01 USD (notional); record `20261212-171639-c2d0ea`
- Candidate #3: **completed** (verified); 58.4 s; 106,961 tokens; 0.02 USD (notional); record `20261212-171738-6f51b4`

##### 2-repeated-reads

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 61.5 s | 51.2 s | −10.3 s (−17%) |
| Tokens | 636,218 | 296,227 | −339,991 (−53%) |
| Tokens per completed task | 212,073 | 98,742 | −113,330 (−53%) |
| Cost (codex, USD, notional) | 0.04 USD (notional) | 0.03 USD (notional) | −0.0033 USD (notional) (−9%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | −0.0011 USD (notional) (−9%) |
| Requests | 36 | 37 | +1 (+3%) |
| Cache read tokens | 532,480 | 171,520 | −360,960 (−68%) |
| Prompt tokens read from cache | 84% | 59% | −26 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 52 | 56 | +4 (+8%) |
| Tool call arguments (characters) | 8,063 (about 2,016 tokens) | 7,711 (about 1,928 tokens) | −352 (−4%) |
| Tool errors | 6 | 9 | +3 (+50%) |
| Tool calls retried after an error | 3 | 6 | +3 (+100%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.8 s; 255,895 tokens; 0.01 USD (notional); record `20261212-170345-b844c1`
- Baseline #2: **completed** (verified); 64.3 s; 221,390 tokens; 0.01 USD (notional); record `20261212-170441-150761`
- Baseline #3: **completed** (verified); 61.5 s; 158,933 tokens; 0.01 USD (notional); record `20261212-170545-2ef434`
- Candidate #1: **completed** (verified); 51.2 s; 116,484 tokens; 0.01 USD (notional); record `20261212-171836-e90ad6`
- Candidate #2: **completed** (verified); 50.1 s; 62,008 tokens; 0.0090 USD (notional); record `20261212-171927-cea2c2`
- Candidate #3: **completed** (verified); 60.0 s; 117,735 tokens; 0.01 USD (notional); record `20261212-172017-d9855b`

##### 3-edits

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.8 s | 56.1 s | +0.3 s (+1%) |
| Tokens | 156,538 | 157,877 | +1,339 (+1%) |
| Tokens per completed task | 52,179 | 52,626 | +446 (+1%) |
| Cost (codex, USD, notional) | 0.02 USD (notional) | 0.02 USD (notional) | +0.0028 USD (notional) (+17%) |
| Cost per completed task (codex, USD, notional) | 0.0055 USD (notional) | 0.0064 USD (notional) | +0.0009 USD (notional) (+17%) |
| Requests | 34 | 41 | +7 (+21%) |
| Cache read tokens | 109,696 | 94,976 | −14,720 (−13%) |
| Prompt tokens read from cache | 72% | 62% | −10 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 79 | 81 | +2 (+3%) |
| Tool call arguments (characters) | 11,157 (about 2,790 tokens) | 10,921 (about 2,731 tokens) | −236 (−2%) |
| Tool errors | 8 | 8 | same |
| Tool calls retried after an error | 5 | 4 | −1 (−20%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 61.6 s; 49,729 tokens; 0.0064 USD (notional); record `20261212-170647-43838a`
- Baseline #2: **completed** (verified); 55.8 s; 57,556 tokens; 0.0047 USD (notional); record `20261212-170748-0cca17`
- Baseline #3: **completed** (verified); 51.4 s; 49,253 tokens; 0.0054 USD (notional); record `20261212-170844-085923`
- Candidate #1: **completed** (verified); 56.1 s; 54,056 tokens; 0.0059 USD (notional); record `20261212-172117-021c86`
- Candidate #2: **completed** (verified); 43.6 s; 39,550 tokens; 0.0057 USD (notional); record `20261212-172214-1d451c`
- Candidate #3: **completed** (verified); 68.2 s; 64,271 tokens; 0.0077 USD (notional); record `20261212-172257-5a8032`

##### 4-long-conversation

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 101.8 s | 84.0 s | −17.8 s (−17%) |
| Tokens | 354,251 | 303,698 | −50,553 (−14%) |
| Tokens per completed task | 118,084 | 101,233 | −16,851 (−14%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.04 USD (notional) | +0.01 USD (notional) (+30%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | +0.0034 USD (notional) (+30%) |
| Requests | 62 | 71 | +9 (+15%) |
| Cache read tokens | 247,168 | 133,632 | −113,536 (−46%) |
| Prompt tokens read from cache | 71% | 45% | −26 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 74 | 93 | +19 (+26%) |
| Tool call arguments (characters) | 19,343 (about 4,836 tokens) | 17,884 (about 4,471 tokens) | −1,459 (−8%) |
| Tool errors | 5 | 5 | same |
| Tool calls retried after an error | 0 | 0 | same |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 101.8 s; 127,240 tokens; 0.01 USD (notional); record `20261212-170935-807d13`
- Baseline #2: **completed** (verified); 114.9 s; 124,574 tokens; 0.01 USD (notional); record `20261212-171117-c2506b`
- Baseline #3: **completed** (verified); 81.4 s; 102,437 tokens; 0.0087 USD (notional); record `20261212-171312-511f22`
- Candidate #1: **completed** (verified); 91.9 s; 106,611 tokens; 0.01 USD (notional); record `20261212-172405-a94ae5`
- Candidate #2: **completed** (verified); 84.0 s; 101,811 tokens; 0.02 USD (notional); record `20261212-172537-9fbb28`
- Candidate #3: **completed** (verified); 75.7 s; 95,276 tokens; 0.01 USD (notional); record `20261212-172701-7b57c1`

</details>

## Full history (no Handoff): the compaction comparison's other arm

- Switched on by `--set handoff.contextShare=null`.
- Replay estimate: none: it takes nothing away; the history summary is judged against it.
- No evidence lost means: it takes nothing out of a tool result.

### Live run

Over the 4 tasks both runs ran unchanged.

|  | Baseline | With the change |
| --- | --- | --- |
| Pass rate (verified) | 12 of 12 (100%) | 12 of 12 (100%) |
| Cost per verified task | 0.009937 USD (notional) | 0.009748 USD (notional) |
| Tokens | 1,677,593 | 1,819,882 |
| Tokens per verified task | 139,799 | 151,657 |
| Harness errors (trials) | 0 | 0 |
| Timeouts (trials) | 0 | 0 |
| Tool errors (results) | 23 | 20 |
| Permission level (sessions) | yolo | yolo |
| Tool outputs summarised | 0 | 0 |
| Masking batches | 0 | 0 |
| History summaries | 0 | 0 |
| Stored output searches | 0 | 0 |
| Calls denied | 0 | 0 |
| Fewest trials of a task | 3 | 3 |

### Decision: not enough evidence

- the runner does not follow Handoffs, so this is a control

<details><summary>The side-by-side (<code>qm eval compare</code>)</summary>

### Evaluation comparison: baseline → history-full

|  | Baseline | Candidate |
| --- | --- | --- |
| Run | `20261212-170054-edbecc` (baseline) | `20261212-172816-532a21` (history-full) |
| Model | codex/gpt-5.6-luna | codex/gpt-5.6-luna |
| Harness | 0.4.8 (25ee34e) | 0.4.8 (25ee34e) |
| Started | 2026-12-12T17:00:54.232Z | 2026-12-12T17:28:16.370Z |
| Trials per task | 3 | 3 |
| Settings set | none | handoff.contextShare=null |
| Suite | `evals/token-efficiency/tasks` | `evals/token-efficiency/tasks` |
| run.json | `<QM_HOME>/evals\runs\20261212-170054-edbecc/run.json` | `<QM_HOME>/evals\runs\20261212-172816-532a21/run.json` |

#### Total

Over the 4 tasks both runs ran unchanged.

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Completion rate | 12 of 12 (100%) | 12 of 12 (100%) | same |
| Failed | 0 | 0 | same |
| False claim | 0 | 0 | same |
| Regression | 0 | 0 | same |
| Timeout | 0 | 0 | same |
| Error | 0 | 0 | same |
| Median time | 61.6 s | 58.3 s | −3.2 s (−5%) |
| Tokens | 1,677,593 | 1,819,882 | +142,289 (+8%) |
| Tokens per completed task | 139,799 | 151,657 | +11,857 (+8%) |
| Cost (codex, USD, notional) | 0.12 USD (notional) | 0.12 USD (notional) | −0.0023 USD (notional) (−2%) |
| Cost per completed task (codex, USD, notional) | 0.0099 USD (notional) | 0.0097 USD (notional) | −0.0002 USD (notional) (−2%) |
| Requests | 166 | 182 | +16 (+10%) |
| Cache read tokens | 1,319,424 | 1,485,056 | +165,632 (+13%) |
| Prompt tokens read from cache | 80% | 83% | +3 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 251 | 254 | +3 (+1%) |
| Tool call arguments (characters) | 46,767 (about 11,692 tokens) | 44,478 (about 11,120 tokens) | −2,289 (−5%) |
| Tool errors | 23 | 20 | −3 (−13%) |
| Tool calls retried after an error | 10 | 7 | −3 (−30%) |
| Requests retried | 0 | 0 | same |

#### Per task

| Task | Baseline | Candidate | Completion |
| --- | --- | --- | --- |
| 1-noisy-tests | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 2-repeated-reads | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 3-edits | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |
| 4-long-conversation | completed, completed, completed | completed, completed, completed | 3 of 3 (100%) → 3 of 3 (100%) |

##### 1-noisy-tests

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.0 s | 47.4 s | −7.6 s (−14%) |
| Tokens | 530,586 | 445,596 | −84,990 (−16%) |
| Tokens per completed task | 176,862 | 148,532 | −28,330 (−16%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.03 USD (notional) | −0.0025 USD (notional) (−8%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | −0.0008 USD (notional) (−8%) |
| Requests | 34 | 38 | +4 (+12%) |
| Cache read tokens | 430,080 | 347,392 | −82,688 (−19%) |
| Prompt tokens read from cache | 82% | 79% | −3 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 46 | 52 | +6 (+13%) |
| Tool call arguments (characters) | 8,204 (about 2,051 tokens) | 6,612 (about 1,653 tokens) | −1,592 (−19%) |
| Tool errors | 4 | 5 | +1 (+25%) |
| Tool calls retried after an error | 2 | 3 | +1 (+50%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.0 s; 161,450 tokens; 0.0099 USD (notional); record `20261212-170055-df2451`
- Baseline #2: **completed** (verified); 52.9 s; 183,937 tokens; 0.01 USD (notional); record `20261212-170151-98e50a`
- Baseline #3: **completed** (verified); 61.6 s; 185,199 tokens; 0.01 USD (notional); record `20261212-170243-29c47f`
- Candidate #1: **completed** (verified); 44.6 s; 129,349 tokens; 0.01 USD (notional); record `20261212-172817-f3ae3b`
- Candidate #2: **completed** (verified); 56.1 s; 148,425 tokens; 0.0087 USD (notional); record `20261212-172902-81ffd5`
- Candidate #3: **completed** (verified); 47.4 s; 167,822 tokens; 0.01 USD (notional); record `20261212-172958-5634b4`

##### 2-repeated-reads

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 61.5 s | 61.3 s | −0.2 s (−0%) |
| Tokens | 636,218 | 882,770 | +246,552 (+39%) |
| Tokens per completed task | 212,073 | 294,257 | +82,184 (+39%) |
| Cost (codex, USD, notional) | 0.04 USD (notional) | 0.04 USD (notional) | +0.0047 USD (notional) (+13%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.01 USD (notional) | +0.0016 USD (notional) (+13%) |
| Requests | 36 | 46 | +10 (+28%) |
| Cache read tokens | 532,480 | 779,776 | +247,296 (+46%) |
| Prompt tokens read from cache | 84% | 89% | +4 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 52 | 53 | +1 (+2%) |
| Tool call arguments (characters) | 8,063 (about 2,016 tokens) | 7,724 (about 1,931 tokens) | −339 (−4%) |
| Tool errors | 6 | 4 | −2 (−33%) |
| Tool calls retried after an error | 3 | 0 | −3 (−100%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 55.8 s; 255,895 tokens; 0.01 USD (notional); record `20261212-170345-b844c1`
- Baseline #2: **completed** (verified); 64.3 s; 221,390 tokens; 0.01 USD (notional); record `20261212-170441-150761`
- Baseline #3: **completed** (verified); 61.5 s; 158,933 tokens; 0.01 USD (notional); record `20261212-170545-2ef434`
- Candidate #1: **completed** (verified); 75.4 s; 309,256 tokens; 0.01 USD (notional); record `20261212-173045-25d7b9`
- Candidate #2: **completed** (verified); 60.6 s; 202,057 tokens; 0.01 USD (notional); record `20261212-173201-7b0c50`
- Candidate #3: **completed** (verified); 61.3 s; 371,457 tokens; 0.01 USD (notional); record `20261212-173301-811380`

##### 3-edits

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 55.8 s | 50.9 s | −4.9 s (−9%) |
| Tokens | 156,538 | 180,176 | +23,638 (+15%) |
| Tokens per completed task | 52,179 | 60,059 | +7,879 (+15%) |
| Cost (codex, USD, notional) | 0.02 USD (notional) | 0.02 USD (notional) | +0.0005 USD (notional) (+3%) |
| Cost per completed task (codex, USD, notional) | 0.0055 USD (notional) | 0.0057 USD (notional) | +0.0002 USD (notional) (+3%) |
| Requests | 34 | 40 | +6 (+18%) |
| Cache read tokens | 109,696 | 130,048 | +20,352 (+19%) |
| Prompt tokens read from cache | 72% | 74% | +2 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 79 | 79 | same |
| Tool call arguments (characters) | 11,157 (about 2,790 tokens) | 9,547 (about 2,387 tokens) | −1,610 (−14%) |
| Tool errors | 8 | 7 | −1 (−13%) |
| Tool calls retried after an error | 5 | 4 | −1 (−20%) |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 61.6 s; 49,729 tokens; 0.0064 USD (notional); record `20261212-170647-43838a`
- Baseline #2: **completed** (verified); 55.8 s; 57,556 tokens; 0.0047 USD (notional); record `20261212-170748-0cca17`
- Baseline #3: **completed** (verified); 51.4 s; 49,253 tokens; 0.0054 USD (notional); record `20261212-170844-085923`
- Candidate #1: **completed** (verified); 50.9 s; 64,238 tokens; 0.0051 USD (notional); record `20261212-173403-50f686`
- Candidate #2: **completed** (verified); 54.5 s; 53,342 tokens; 0.0058 USD (notional); record `20261212-173454-d02e6f`
- Candidate #3: **completed** (verified); 49.9 s; 62,596 tokens; 0.0060 USD (notional); record `20261212-173548-a11436`

##### 4-long-conversation

|  | Baseline | Candidate | Change |
| --- | --- | --- | --- |
| Outcomes | completed, completed, completed | completed, completed, completed |  |
| Completion rate | 3 of 3 (100%) | 3 of 3 (100%) | same |
| Median time | 101.8 s | 87.9 s | −13.9 s (−14%) |
| Tokens | 354,251 | 311,340 | −42,911 (−12%) |
| Tokens per completed task | 118,084 | 103,780 | −14,304 (−12%) |
| Cost (codex, USD, notional) | 0.03 USD (notional) | 0.03 USD (notional) | −0.0050 USD (notional) (−15%) |
| Cost per completed task (codex, USD, notional) | 0.01 USD (notional) | 0.0097 USD (notional) | −0.0017 USD (notional) (−15%) |
| Requests | 62 | 58 | −4 (−6%) |
| Cache read tokens | 247,168 | 227,840 | −19,328 (−8%) |
| Prompt tokens read from cache | 71% | 75% | +4 points |
| Tool definitions per request (characters) | 8,871 (about 2,218 tokens) | 8,871 (about 2,218 tokens) | same |
| Tool calls | 74 | 70 | −4 (−5%) |
| Tool call arguments (characters) | 19,343 (about 4,836 tokens) | 20,595 (about 5,149 tokens) | +1,252 (+6%) |
| Tool errors | 5 | 4 | −1 (−20%) |
| Tool calls retried after an error | 0 | 0 | same |
| Requests retried | 0 | 0 | same |

- Baseline #1: **completed** (verified); 101.8 s; 127,240 tokens; 0.01 USD (notional); record `20261212-170935-807d13`
- Baseline #2: **completed** (verified); 114.9 s; 124,574 tokens; 0.01 USD (notional); record `20261212-171117-c2506b`
- Baseline #3: **completed** (verified); 81.4 s; 102,437 tokens; 0.0087 USD (notional); record `20261212-171312-511f22`
- Candidate #1: **completed** (verified); 80.9 s; 91,734 tokens; 0.0093 USD (notional); record `20261212-173638-8164d4`
- Candidate #2: **completed** (verified); 87.9 s; 101,939 tokens; 0.0092 USD (notional); record `20261212-173759-5e4039`
- Candidate #3: **completed** (verified); 90.2 s; 117,667 tokens; 0.01 USD (notional); record `20261212-173927-4499e7`

</details>

## Handoffs (compaction by a new session)

Not measurable by this runner: a Handoff is judged between turns and the runner does not follow a Session Chain, so in a one-prompt evaluation it cannot differ from full history.

## Reproduce the comparison

On one model and one harness revision, 3 trials of each task, each change's run beside one baseline (remote runs may use subscription quota or incur charges). Then the report over them:

```
qm eval run evals/token-efficiency/tasks --model codex/gpt-5.6-luna --trials 3 --label baseline
qm eval run evals/token-efficiency/tasks --model codex/gpt-5.6-luna --trials 3 --label summarisers --set 'summarisers=["bun-test","tsc","collapse"]'
qm eval run evals/token-efficiency/tasks --model codex/gpt-5.6-luna --trials 3 --label masking --set masking.on=true --set masking.contextShare=0.3 --set masking.keep=4 --set contextCap=0.1 --set handoff.contextShare=null
qm eval run evals/token-efficiency/tasks --model codex/gpt-5.6-luna --trials 3 --label result-search --set tools.result_search=true
qm eval run evals/token-efficiency/tasks --model codex/gpt-5.6-luna --trials 3 --label interface-short --set tools.interface=short
qm eval run evals/token-efficiency/tasks --model codex/gpt-5.6-luna --trials 3 --label interface-file --set tools.interface=file
qm eval run evals/token-efficiency/tasks --model codex/gpt-5.6-luna --trials 3 --label history-summary --set history.summarise=true --set history.contextShare=0.3 --set history.keep=8 --set contextCap=0.1 --set handoff.contextShare=null
qm eval run evals/token-efficiency/tasks --model codex/gpt-5.6-luna --trials 3 --label history-full --set handoff.contextShare=null
qm eval report <baseline run> <summarisers run> <masking run> <result-search run> <interface-short run> <interface-file run> <history-summary run> <history-full run> --estimate --out .scratch/token-efficiency/report.md
```
