# Desktop recovery and native measurements (#102)

2026-12-17. Candidate: local release build on b2dcf8f with this branch's desktop changes, not a published update. Baseline: official npm 0.5.13. Windows 11 Pro 10.0.26300, i7-8700K, RTX 3090 driver 32.0.16.1692, Ultimate Performance, WebView2 159.0.4402.55, devicePixelRatio 1.06. Windows reports 143 Hz; the missed-frame calculation uses the nominal 144 Hz. [Numeric samples](desktop-reliability-102.jsonl) contain no prompts, process names or profile paths.

Candidate SHA-256:

- qm.exe: `9389777B016BC8F1FA1E37FD34F767F82F2AD7C08D5E7DB77CDB06F0DCE327E8`
- quartermaster.exe: `02B04FC553ADADE91C52B67F74013F2FD10E2284678D79524B52A2616F89270B`

## Reproduce with disposable profiles

```powershell
bun run build:app
$env:QM_CLI = (Resolve-Path app/src-tauri/target/release/qm.exe).Path
$env:QM_TEST_WEBVIEW = '1'
$env:QM_TEST_HZ = '144'
bun test test/ui-session-responsiveness.test.ts
bun scripts/check-desktop-tools.ts
bun scripts/check-live-activity.ts --heavy --samples
bun scripts/check-live-activity.ts --heavy --system
$env:QM_TEST_DISABLE_GPU = '1'
bun scripts/check-live-activity.ts --heavy --system
Remove-Item Env:QM_TEST_DISABLE_GPU
$env:QM_SOAK_MINUTES = '30'
bun scripts/check-live-activity.ts --heavy
Remove-Item Env:QM_SOAK_MINUTES,Env:QM_TEST_WEBVIEW,Env:QM_TEST_HZ,Env:QM_CLI
```

Repeat the samples command with QM_CLI pointing at the official pair. Sequence: baseline/candidate, candidate/baseline, baseline/candidate. Each launch uses a fresh profile and fake provider. The history contains 104,001 o200k tokens of synthetic prose. Two background shell jobs print synthetic test counts during Markdown streaming; these are not delegated workers or actual project checks. Each probe types 62 characters and records 180 scrolling intervals. These are animation-frame callbacks, not physical display latency.

| Mode | Input p95 ms by run | Scroll p95 ms by run | Raster / compositing |
| --- | --- | --- | --- |
| Smooth, baseline | 6.8, 7.5, 7.6 | 7.1, 7.1, 7.1 | enabled / enabled |
| Smooth, candidate | 6.8, 5.9, 6.5 | 7.0, 7.0, 7.1 | enabled / enabled |
| System, candidate | 5.7 | 7.1 | enabled / enabled |
| External disable-GPU, candidate | 5.5 | 7.0 | disabled_software / disabled_software |

All eight probes retained draft, focus and positions through activity dismissal. No sampled interval over 50 ms. The 8.7 ms scroll and 50 ms input p95 targets held here. No attribution of a speedup or justification for changing Markdown parsing, virtualizing the transcript or enabling terminal WebGL. To roll back graphics preferences use System default. The software case uses an explicit external flag, not an automatic renderer-crash recovery test.

## Resources and limits of inference

One candidate run sampled the disposable process tree at startup, roughly once per minute with both shell jobs active for 30 minutes after streaming, then after dismissal and another 30 seconds idle. It did not type continuously for 30 minutes. CPU is normalized across logical processors. GPU percent is the maximum observed per-process engine counter, not whole-device utilization. Missing counters are null. MB below are decimal; the working set sums processes and may count shared pages twice.

| Metric | Startup | Active min–max (30 samples) | Idle |
| --- | ---: | ---: | ---: |
| Private MB | 326 | 717–983 | 670 |
| Working set MB | 468 | 1061–1167 | 843 |
| CPU % | 0 | 0.33–6.75 | 0 |
| GPU engine % | 0 | 0–2 | 0 |
| Dedicated GPU MB | 38 | 36–47 | 31 |
| Shared GPU MB | 3.2 | 3.2–4.4 | 3.4 |

The large transcript remained open at idle. Private bytes fell after the jobs ended, but this does not establish absence of retained growth. Repeat matched warm cycles and baseline soaks before setting memory budgets.

## Recovery evidence and open cases

- #103–104: `bun test test/storage-recovery.test.ts test/trash-preview.test.ts test/ui-storage-recovery.test.ts test/trash-links.test.ts` passed 10 tests, 68 assertions. The linked crash fixture exits a child immediately after first record publication; originals remain and retry is blocked. Separate offline restart verifies replay, draft and shared checkpoint bytes. Missing paths count as unknown, not proof that data was deleted. No real locks removed or profile repaired. Recovering partially published files still requires operator review.
- #105–107: `bun test test/ui-live-reliability.test.ts test/desktop-run.test.ts test/ui-goal-banner.test.ts` exercises subscription errors, rejected terminal stops and goal limits. Packaged 5/10-tab probes restored registrations in 3,860/3,856 ms including a 2,500 ms simulated outage. The original long shell remained active, the draft survived and the provider saw exactly three requests. The native tools probe checked real terminal restart and shutdown; a mocked desktop bridge tested rejected and delayed stops. No real machine sleep or forced operating-system kill failure.
- #132–134 remain partial: no warm-profile matrix, physical 60/120 Hz or integrated GPU measurements, renderer crash/restart testing, sustained multi-worker terminal+checks load, or complete accessibility and repeated idle-retention sign-off. These results are not a daily-driver sign-off.

## Follow-up: mid-steer recovery, warm profiles and frame pacing

Using the same packaged candidate above, disconnect the shared stream as the steer POST is dispatched. The test holds the old reply, types a new unsent draft and checks the redirected request, restored reply and other tab. `bun test test/ui-session-responsiveness.test.ts` in native mode passed 45 assertions. Five/ten tabs reconnected in 3,855/3,856 ms initially and displayed the redirected reply after 3,848/3,840 ms. The provider received the steer once, never the new draft. The simulated 36-second sleep heartbeat test and four sequential outages passed separately. These do not substitute for physical sleep/wake.

With the same `QM_CLI`, `QM_TEST_WEBVIEW=1` and `QM_TEST_HZ=144` setup:

```powershell
bun scripts/check-live-activity.ts --heavy --warm --samples
bun scripts/check-live-activity.ts --heavy --profile --samples --system
bun scripts/check-live-activity.ts --heavy --profile --samples
bun scripts/check-live-activity.ts --heavy --profile --samples --accessibility
```

Warm means starting the app, waiting for the sidebar, closing, then reopening the same disposable WebView profile for the measured workload. It does not mean a preloaded transcript. The three pairs were candidate/baseline, baseline/candidate, candidate/baseline. These samples **precede** the pacing change.

| Warm run | Input p95 ms | Scroll p95 ms | Active private MB | Idle private MB after 30 s |
| --- | --- | --- | --- | --- |
| Official 0.5.13 | 7.2 / 8.9 / 11.2 | 7.1 / 7.1 / 7.1 | 1038 / 1007 / 936 | 667 / 662 / 616 |
| Initial candidate | 7.8 / 10.0 / 8.9 | 7.1 / 7.1 / 7.1 | 1023 / 1045 / 964 | 669 / 679 / 621 |

### Profiling and mitigation

Two additional fresh Smooth probes missed the 8.7 ms target (13.9/14.0 ms p95). Both misses are retained in the samples. Alternating System and Smooth with CDP Performance metrics reproduced the problem. Durations below are accumulated renderer counters from just before typing to completion of typing and scrolling, not time per frame. The counters overlap and must not be summed.

| Probe | Scroll p95 ms | Missed intervals | Script ms | Layout ms |
| --- | --- | --- | --- | --- |
| System default | 7.1 / 7.0 / 7.1 | 0 / 0 / 0 | 618 / 638 / 684 | 184 / 167 / 196 |
| Smooth before | 7.1 / 13.9 / 14.0 | 1 / 27 / 28 | 2022 / 2118 / 2217 | 315 / 324 / 354 |
| Smooth after | 7.1 / 7.1 / 7.1 | 0 / 0 / 0 | 603 / 582 / 566 | 168 / 161 / 162 |

Only the sidecar changed for the last three probes (SHA-256 `037AF9628A7E9AC8FD8A4E7A5662E706DBFD828415E0053049522E2366450031`). An accumulated burst of at least 64 UTF-16 units now renders at once rather than triggering several partial Markdown renders. Small chunks retain grapheme-aware pacing. Median script duration dropped from 2,118 to 582 ms. This supports reducing repeated rendering work on this fixture, not a hardware-wide default change. The profile probes are sequential, not a randomized benchmark.

After the timing interval, `--accessibility` checks dark/light emulation with reduced motion, Tab and Shift+Tab focus, transcript search, selection, intercepted copy without changing the host clipboard, accessible text, draft preservation and in-place refresh. Passed on initial Smooth, System and forced software modes and all three paced Smooth runs. No real screen reader or renderer crash was tested. The warm trials address the earlier missing warm-profile measurements, not sustained warm soaks or other physical displays. Retain the outstanding hardware, renderer-failure, accessibility and workload cases above.
