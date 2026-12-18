# Quartermaster Windows evaluation

12 December 2026 · Windows 11 Pro · Core i7-8700K · Bun 1.4.5 · x64

**Decision — ready for a supervised desktop trial.** The [roadmap](roadmap.md) still requires a 30-minute developer walkthrough, real multi-provider scenarios and a week of daily work. There was no Copilot call or live subscription use beyond the approved trials. The local npm installation now runs 0.4.8 at 7056e37.

## Live chief and workers on this repository · 6c548bc

18 December 2026. Ticket 09's live trial: one feature request on Quartermaster itself, run once as a chief with two writing workers and once as a single session, each in a fresh detached worktree of 6c548bc with `bun install` done. The request asked for two independent CLI options: `qm sessions --limit <n>` and `qm worktrees --json`, each with tests and help text. Driver: `.scratch/chief-workers/live/run.ts`. It starts `qm serve` on the developer's QM_HOME, accepts every reported worker through the review API (as Accept does), then runs the same verification in both folders: `bun run typecheck` and the two test files. Permission level was yolo and the provider was Codex on a subscription. Costs are API-equivalent and notional.

| | Chief and two workers | Single session |
| --- | --- | --- |
| Sessions | chief `20261218-150209-fc2992` (gpt-6.3-astra); workers `…-2426b9` (gpt-6.2-sol, option 1) and `…-b489b3` (gpt-6-luna, option 2) | `20261218-150838-db0d25` (gpt-6.3-astra), workers disabled |
| Time to a verified result | 302 s: 288 s for the turn, then 14 s for two accepts and the chief's checks | 215 s |
| Requests | 29 (2 + 11 + 16) | 21 |
| Input / output / cached read | 48,207 / 5,719 / 319,160 | 23,300 / 3,592 / 248,159 |
| Notional cost | $0.178 ($0.088 + $0.085 + $0.005) | $0.429 |
| Verification | typecheck passed; 10/10 tests | typecheck passed; 9/9 tests |
| Diff | 5 files, +110 −20 | 5 files, +79 −27 |

- **Integration worked as designed.** Both workers edited separate hunks of `src/cli.ts`. The Combined view reported no conflicts, both plans applied every file, and the chief's typecheck passed after each accept (`check_run` exit 0, twice). The chief made no edits of its own. It sent one `delegate` call and one closing summary.
- **The single session was faster here.** On this task the two workers' parallel turns did not beat one session on the stronger model. The chief tree cost less because the workers used cheaper models. One pair is not enough to establish either difference. Luna's $0.0049 for about 213k tokens looks low and the price table should be rechecked before relying on it.
- **Quality.** Both met the spec. The gpt-6.2-sol worker summarises every record and then slices for `--limit`. The single session slices the record paths first, so it reads fewer files. The chief did not review the workers' code. Review was left to the developer, as the spec intends.
- **Every request rebuilds.** `qm request` verified the last request of each of the four sessions byte for byte. The chief's `qm replay` verified fully.

**Frictions found.**
1. **Worker worktrees start without dependencies.** Each worker's baseline check ran on creation, before `node_modules` existed, and recorded typecheck as failed (exit 1 in 0.2 s and 1.2 s). Both workers then ran `bun install --frozen-lockfile` because the brief said to. A brief without that line would have spent a turn discovering it. The broken baseline also means "existing failure" cannot be told apart from a missing setup. A worktree setup command (like eval's `setup`) run before the baseline would fix both.
2. **`qm replay` reports unreproduced `read` results.** Replay reports that the recorded rules do not reproduce 3, 3 and 8 tool results in the workers and the single session, every one a whole read of a large source file (rule `whole`). The ten recent sessions checked, from 17 December, show the same message, so the trials did not cause it. Requests still rebuild byte for byte. The replay check, or the `whole` rule's determinism, needs a diagnosis.
3. **`qm serve` exits when stdin closes.** A script must keep a stdin pipe open, as the app does. This is intended, but the usage line is the only place it is stated.
4. The driver stops the server after verification, so the chief's record has no `session_end` and `qm cost --tree` lists it as interrupted. This is an artifact of the driver.

## Native desktop performance · 7056e37

All seven long-session cases passed on each of five fresh WebView2 launches with the installed Windows binaries. This was the 1,133 × 756 desktop viewport at device pixel ratio 1.06 with Smooth streaming and WebView2 158.0.4370.61. The app ran against a local provider in isolated profiles. All timings are rounded milliseconds. Frame, typing and readback columns show the slowest observed event in each run.

| Run | Open 2,000 entries | Scroll frame | Typing at 100 deltas/s | Typing during readback | Stop feedback | Stop control removed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 336 | 7 | 12 | 14 | 5 | 37 |
| 2 | 311 | 7 | 13 | 10 | 9 | 37 |
| 3 | 277 | 7 | 11 | 15 | 4 | 33 |
| 4 | 292 | 7 | 12 | 15 | 9 | 38 |
| 5 | 291 | 7 | 12 | 15 | 9 | 37 |

Median session opening took 292 ms from the session link in the running app to the frame after the last turn appeared. Opening stayed under 1,000 ms. Scrolling, keyboard response and Stop feedback stayed under 50 ms. Typing used the second animation frame after the key event. Stop feedback means the button became disabled or disappeared. The test separately checked the interrupt message, retained draft, reading position and request count. The split Markdown case verified the complete 300-line code block, table cell and unsent draft. These results cover the local interface. They exclude startup, physical display latency and live model response time.

To repeat, set `QM_CLI` to the installed `qm.exe`, set `QM_PERF_DESKTOP=1` and run `bun test --timeout 30000 test/ui-performance.test.ts`. The native option retains the original local thresholds. The default browser mode also passed all seven cases once on this build. Its fixed viewport and launch sequence differ, so its results are separate.

## Installed desktop provider checks · 7056e37

The installed WebView2 app and core matched the portable binaries. All nine scenarios below passed in fresh temporary profiles. The model servers, sign-ins and token counts were local fixtures. The filesystem scenario used the official MCP server 2.4.3. No live inference, API charge or subscription trial was involved.

| Local fixture | Extensions and skills | Filesystem MCP | Last turn below threshold | First Handoff |
| --- | --- | --- | ---: | ---: |
| Anthropic Messages | Passed | Passed | 71,999 | 72,000 |
| Copilot Chat Completions | Passed | Passed | 23,039 | 23,040 |
| Codex Responses | Passed | Passed | 97,919 | 97,920 |

Each Handoff occurred once at 40% of the 90% context cap. The Copilot fixture uses its 64,000-token prompt limit. Open tasks carried forward, the unsent draft survived tab switching and an approved memory could be found after restarting. The tests checked recorded usage and reconstructed each request at cleanup.

Each provider ran a project command, a dialog, a skill with arguments, a skill read requested by the scripted model, an extension tool, steering and a queued follow-up. The real filesystem server read a Unicode path, preserved the original after denial, wrote only after approval and stopped with each session. A second session reused the catalogue, deferred startup until the read and retrieved the approved bytes. Separate sign-in, restart, Restore and sign-out tests passed on all three fixtures. The rename walkthrough rejected stale approval, passed at four widths and preserved an external edit after Restore.

The first Codex extension and filesystem checks failed in the test reader. Responses appends an item ID to the call ID. The test now recognizes the fixture's item suffix only on Codex and requires one matching result. The app and its records were unchanged. All nine cases passed with the shared reader.

To repeat on Windows, set `QM_CLI` to the installed `qm.exe` beside `quartermaster.exe`. Set `QM_TEST_PROVIDER` to `anthropic`, `copilot` or `codex` in a test shell. Run each command for each fixture, with `$entry` pointing to the installed filesystem server's `dist/index.js`.

```powershell
bun scripts/check-desktop-extensible.ts
bun scripts/check-desktop-filesystem.ts $entry
bun scripts/check-desktop-chain.ts
```

Run `bun scripts/check-desktop-providers.ts` once for all three account flows and `bun scripts/check-desktop-rename.ts` once for rename and Restore. These tests leave [the live account walkthrough](extensible/issues/12-manual-check.md) open.

## Held keys and permission decisions · 7056e37

**High severity.** On ebd4653 a held Enter activated Allow after focus moved from the composer. The installed desktop received a repeated Enter on Allow, dispatched a click, wrote the test file and sent the next scripted request. An isolated probe cancelled just the repeated keydown. The file stayed absent and the provider had one request. The automated regression also reproduced the write when Enter moved from an unsent draft to the prompt.

The app intercepts repeated Enter and Escape before they can answer another question. Multiline editing and composition remain available. The permission buttons expose the request heading and worker identity when applicable. This keeps patch contents out of the button description. The packaged and installed WebView2 walkthroughs both kept the write pending, verified the filename on Allow and Deny in the accessibility tree, denied the first write with a fresh Escape and allowed the second with a new Enter. Only the second content reached disk. The held-key dialog test checked the recorded answers to three consecutive questions.

Type checking passed. The packaged core passed 29 tests in six files with 237 assertions across permission rendering, workers, dialogs, the composer, budgets and workflow gates. The local fixtures used no live quota. This checks the accessibility information exposed by the desktop. Spoken output and sustained real use still require observation.

## Concurrent visual checks · ebd4653

A second Quartermaster process could delete a file from a running visual check's temporary profile. The check had no session running mark. The regression test failed before the fix. The profile name now includes its owner's process ID from the moment the folder is created. Cleanup skips live owners and ordinary files, removes folders with exited owners and uses session marks for legacy folders. If Windows reuses an ID, cleanup waits until that process exits.

Type checking passed. The four affected test files passed 24 tests with 116 assertions. Six checks with the packaged executable rejected the broken action and 120-pixel shift on both fixtures, then measured zero difference after repair. Profile cleanup took 279–548 ms. The installed Windows desktop opened and connected to the local core. The keyboard walkthrough verified focus, thinking selection, file permissions and draft preservation on cancellation. No new provider calls were made. The full suite result below belongs to the earlier build.

## Browser shutdown · 806a6a3

The Windows trace separated process exit from stream closure. The Edge process exited after 239 ms. Windows confirmed it was gone, but stdout and stderr stayed open until 15,106 ms. Playwright logged the later close event as process exit. Reducing the shutdown grace period did not fix this and was discarded.

The pinned Playwright patch on Windows with Bun gives the two diagnostic streams 100 ms to drain after process exit. It leaves the live browser, protocol pipes and profile cleanup alone. The test in `test/session-browser.test.ts` reproduces the problem with a helper inheriting both streams. It failed before the fix and passed afterward. The prototype removed all 27 temporary profiles in 250–487 ms per shutdown. On the new core, three button checks and three table checks took 247–449 ms to clean up. Both fixtures rejected a broken action and a shifted layout and passed after repair.

Type checking and 16 focused browser, visual and Checks tests passed with 94 assertions. The installed desktop launched and reached the updated core. The native shell was unchanged. The full 1,644-test run below applies to the preceding build.

## Visual checks and cancellation · 8e47ab1

On 6b4cb9f, cancelling a visual check could return before Edge stopped. The abort handler started closing the browser and the final cleanup saw no running browser to wait for. A regression test observed the page still open. Both callers now await the same shutdown. A second test stops a check during navigation and verifies that the temporary profile is gone when the check reports interruption.

Reopening a pending capture previously issued a second image request. The Checks panel now shares that request and keeps the result tied to the session and screenshot digest. Rerunning with a changed page fetched the new screenshot only when expanded. In WebView2, reopening a held request issued one fetch. A simulated cleanup time of 15.2 seconds fit a 419-pixel panel. The real cleanup for this rendering check took 352 ms.

**Timing and retention.** To reproduce, point `QM_CLI` at the package's `qm.exe`. Run `bun scripts/bench-visual.ts` and `bun scripts/bench-visual.ts --dense`. Both fixtures run on loopback with no model requests. Each uses a 1,024 × 768 viewport. The second adds a 20-row table. The source-level browser harness measures seven consecutive snapshots, screenshots, encodes, local stores, reads and pixel comparisons. The packaged core runs the criteria and serves the saved image and text. Both pages failed when the button broke and again when shifted 120 pixels. The fixed page returned to zero pixel difference. Retrying the same capture seven times left one file in the capture store.

Three launches per fixture on 8e47ab1, reversing the order in the middle pair. Startup, navigation and closing are medians of three local Edge sessions. Other stage times are medians of 21 samples per fixture. Times are in milliseconds.

| Stage | Button | 20-row table |
| --- | ---: | ---: |
| Edge startup / local navigation / close | 818 / 71 / 259 | 721 / 65 / 264 |
| Accessibility snapshot / PNG capture | 2.50 / 25.27 | 6.98 / 32.30 |
| Base64 encoding / store / read | 0.012 / 0.71 / 0.96 | 0.044 / 0.75 / 4.99 |
| Full pixel comparison | 22.53 | 24.13 |
| Image response / base64 decode | 1.45 / 0.028 | 1.61 / 0.074 |
| Text verdict response | 1.35 | 1.06 |
| Snapshot / PNG bytes | 57 / 7,097 | 3,819 / 57,363 |
| Image / verdict JSON bytes | 9,474 / 33 | 76,494 / 33 |
| Output store after all three checks | 21,284 bytes | 172,101 bytes |

The six Edge processes sampled after the capture workload reported 234–248 MiB total private memory and 3.44–4.11 cumulative CPU seconds. These point samples exclude the core, test runner and subprocesses for the separate packaged checks. Bytes exclude transport headers and model-specific processing. The 33-byte success verdict conveys the outcome alone. Keep ordinary verdicts textual and retrieve images on demand when layout matters.

The 18 packaged checks included six broken interactions, six shifts and six repairs. In two of them, cleanup took 15,129 and 15,140 ms. Cleanup took 246–327 ms in the other 16. Broken interactions took 4.1–4.2 seconds including the expected three-second wait for missing text. With an intact button, the other ten checks took 1.37–1.46 seconds.

**Intermittent delay.** Before the change, five of twelve checks with an intact button took 16.3–16.4 seconds. One separate Playwright trace finished capturing the page before shutdown began at 1,108 ms. Edge exited at 16,197 ms. In a local reproduction, two of ten direct closes and one of 29 page-first closes took over 15 seconds. InPrivate also stalled once in eight attempts. Neither alternative shipped. The Checks panel now reports browser cleanup when it takes at least one second. This includes waiting for Edge and profile cleanup. A delay can still occur, and the underlying Windows or Edge cause remains unknown.

**Windows validation.** The release passed type checking, 1,637 functional tests with 10,990 assertions across 185 files and all seven performance tests in five consecutive rounds. A 2,000-entry conversation opened in 406–486 ms. The longest scroll frame was 8 ms. During a large streamed reply the slowest keypress to the second frame was 18 ms. Stop showed feedback in 8–10 ms and disappeared in 31–61 ms. All 12 review reproductions, 18 emulated layouts, 13 UI Automation views, keyboard controls, provider simulations, skills, filesystem MCP, memory, Handoff, rename and restore passed. Both installed executables matched the verified portable archive. An offline npm installation matched both files. The global desktop launcher and keyboard walkthrough ran with a temporary home. No additional live model calls were made.

## Keyboard controls and Windows installation · 6b4cb9f

The keyboard walkthrough on e98e0a3 lost focus after changing the thinking level. Recovering the control took 19 Tab presses in that session. Escape in the message box also failed to interrupt a reply. The first fixes landed in fef7a41. A cold menu then exposed a third issue. Escape could miss the visible menu while the list was still loading. Holding the models response reproduced it reliably. In 6b4cb9f, the menu itself takes focus until an item can receive it. Both Escape and Tab work before the response arrives.

The thinking control stays focusable while the switch is pending. A second change is blocked until acknowledgement, and focus stays wherever the user moved it. Escape closes a suggestion list first. During a reply it interrupts from the message box and keeps the next draft. The keyboard tests include repeated keys and delayed responses.

To repeat the packaged walkthrough, set `QM_CLI` to the path of `qm.exe` beside `quartermaster.exe` and run `bun scripts/check-desktop-keyboard.ts` on Windows. Using a temporary home and a local provider, it starts a session from the sidebar, opens and closes the menu, changes Medium to Low and back, denies a write with Escape, allows the next with Enter, compares the bytes on disk and interrupts a reply with an unsent draft. The extracted and globally installed copies passed.

**Layout.** In WebView2, controls on 372 and 734 CSS pixel rows stayed aligned. The model name ended six pixels before the arrow. Vertical differences between the labels and chevrons were below 0.01 pixels. A separate Edge run checked six widths from 360 to 1,360 pixels, each with light, dark and forced colors, reduced motion and a device scale factor of 1.5. In all 18 cases simulated taps opened and dismissed the menu without changing the draft. Physical touch and screen reader operation still need direct observation.

**Release checks.** Type checking passed. The extracted executable passed 1,635 functional tests in 185 files with 10,976 assertions. The remaining file holds seven distinct performance cases. All seven passed in five consecutive runs. A 2,000-entry conversation opened in 442–522 ms. The longest scrolling frame was 7 ms. During the large reply the slowest keypress to the second frame was 18 ms. Stop showed feedback in 5–10 ms and disappeared in 37–42 ms. The desktop passed 12 review reproductions, 13 Windows UI Automation views, selection retention while streaming, all three locally simulated provider flows, extensions, skills, the real filesystem MCP scenario below, Handoff, memory recall, rename and restore. No additional provider quota was used.

**Install.** Both ZIP binaries matched the offline npm staging install and the updated global executables. The wrapper scripts and package manifest matched the existing installation. The previous pair was backed up before replacement. Both CLI launchers reported 0.4.8 at 6b4cb9f, and the global desktop launcher reached the local core. The unsigned installer was built and hashed only.

## Installed filesystem MCP and skills · e98e0a3

On 12 December the global npm launchers resolved to build e98e0a3. Both executables matched the reviewed ZIP. The global desktop launcher opened the app and reached its local core with a temporary home. An additional WebView2 integration check ran the installed pair against the official `@modelcontextprotocol/server-filesystem` 2.4.3 stdio server with Node 24.0.2. The server's only configured folder was the disposable sample directory. The model provider ran locally with scripted responses.

An ordinary first message started no server. A `/review-note quarterly` skill expanded its argument before the first tool search. Searching for “read text file” returned the named MCP definition. One server started and read a filename with spaces and non-ASCII characters. Denying the first write preserved the original bytes. Allowing the second produced exactly the expected UTF-8 text. After ending that session, a new session found the tool from the catalogue without starting another process. Its first read started a new process and returned the approved bytes. Both processes exited on End session while the desktop stayed open. The harness checked hashes and message reconstruction for both records. All 70 focused tests across the four MCP and skills test files passed with 216 assertions. These were part of the existing test inventory.

To repeat, set `QM_CLI` to the absolute path of `qm.exe` beside the desktop executable. With Node on PATH and the filesystem package available locally, run `bun scripts/check-desktop-filesystem.ts <path-to-server-filesystem/dist/index.js>`. The check uses a separate home and a temporary project. It adds no MCP configuration to the user's installation. Live model selection, tool choice and the full provider scenarios in [ticket 12](extensible/issues/12-manual-check.md) still need direct evidence.

## Reading while a response streams · e98e0a3

The earlier scroll test proved the vertical position of the conversation. It missed the reading position inside one wide code block. On 9169d4a, selecting 20 characters backwards and scrolling 200 CSS pixels to the right gave an empty selection and offset zero as more code arrived. The problem remained after syntax highlighting. A separate test reproduced lost selection in a growing paragraph.

**Fix.** Preserve matching elements and append text to growing text nodes. Retain the same turn when its work folds. When highlighting splits selected text across spans, map the selection endpoints back only if the preceding text still matches. The native desktop on e98e0a3 kept all 20 characters and the 200-pixel offset after 131 lines arrived, then after the last line, highlighting and folding. The complete code matched the source. The two regression tests and all prior rendering tests passed. A Markdown reinterpretation that changes text before the selection can still invalidate the affected endpoint.

**Why the implementation changed.** The first fix on c6d872a preserved the selection, but appending the children of the newly highlighted block took 14.9 and 17.2 ms in two instrumented native replies. The earlier build stayed below the 0.8 ms reporting threshold. Keeping the scroller and inserting the entire highlighted code subtree brought the append below the threshold again on both prototype replies. This is the DOM insertion time, excluding parsing, highlighting and physical paint.

**Long session.** The new case in `test/ui-performance.test.ts` scrolls back two view heights during a code reply, types a draft, stops the reply with the provider still sending, verifies the interruption and checks the original scroll position, exact draft and single request. The first observer ran too late, after the application had disabled Stop. A simultaneous capture listener measured 7.5 ms to feedback and 42 ms to removal in one trace. The regression now measures both. The feedback budget uses the existing 50 ms local input limit. One intermediate session opened in 1,056 ms and missed the one-second target. The five isolated repeats on that intermediate build took 564–686 ms.

Across five isolated runs of the extracted release, all 35 cases passed. The 2,000-entry session opened in 675, 571, 635, 514 and 513 ms (median 571 ms). The worst scroll frame was 7 ms. Typing at 100 updates per second took at most 14 ms to the second animation frame. In the combined reading and interruption case the slowest key took 17 ms to the second frame. Stop feedback took 6–10 ms and the button disappeared in 37–40 ms. These callbacks and DOM observations are proxies for responsiveness. They do not measure physical paint or when a provider stopped billing.

**Packaged comparison.** The two first replies on e98e0a3 reached the page in 38 and 39 ms, compared with 34 ms on both earlier launches. Repeat replies took 13–15 ms on both builds. All eight sessions preserved the draft, code and table. No long tasks were recorded. Two pairs cannot establish a general speed change. The longest gap between DOM text changes on e98e0a3 was 50 ms. The worst two-frame key delay was 15 ms compared with 17 ms on 9169d4a. The prior isolated 126 ms gap did not recur. The cause of that outlier is still unknown.

**Release.** The 1,634 functional tests passed with 10,960 assertions across 185 distinct files. The seven performance cases bring the total to 1,641 distinct cases. The 186 files accounted for every test under `test` and the seven evaluation fixture tests under `evals`. The release CLI digest matched the extracted and installed CLI. The desktop also matched between the ZIP and an offline local npm installation. The unsigned setup file was built and hashed only. All 12 desktop review reproductions passed. The native composer retained a 6 px model gap and centered controls at 372 and 734 px. The installed pair passed the simulated provider, skills, extension, lazy MCP, 40% Handoff, memory, rename, Restore and 13 UI Automation views. The installed testing used an isolated prefix. No additional live provider calls or changes to the normal installation were made. The remaining real-use checks at the top still apply.

## Review resolution on 9169d4a

All nine findings from the 82fb6fc review passed their local reproductions. The extracted Windows pair ran 12 desktop scenarios. Duplicate context blocked Restore and worker acceptance. An applied Restore invalidated a previous pass. A resumed check with a new definition inherited no pass or baseline. After a failing rerun the approval disappeared and another client received HTTP 409. The core also rejected an earlier claim revision.

Cancellation during the worker baseline produced no worker requests, tool calls or file writes. Continuing a worker separately consumed request four and prevented a fifth request across tree, day and month limits. Simultaneous chief and worker continuations shared the last reservation. Worker fallback respected both allowed and restricted lists. Two usage segments still produced a single Restore plan for both files. The successor sent the pending instruction once. Reopening the session did not send it again.

The composer now shows only the selected thinking level until opened. Native checks at 372 and 734 pixels of usable width measured a six-pixel model-to-chevron gap, with the centers of both labels, chevrons and Send aligned within 0.01 pixels. Keyboard selection and delayed acknowledgement preserved the draft. Escape and Keep editing retained an unsent draft, explicit discard sent nothing and line 101 stayed on one line in a Restore preview.

Four batches passed 1,632 tests across 185 files using the final executable. The six performance tests passed five times each in isolation, bringing the total to 1,638 distinct tests. The 2,000-entry session opened in 411–602 ms (median 521 ms). The longest scroll frame was 7 ms. Worst keypress-to-paint delay during 100 streaming updates per second was 14 ms.

Three local provider simulations passed sign-in, approvals and denials, restart, Restore, sign-out and record rebuild. Desktop checks passed for skills, local MCP discovery and permissions, extensions, Handoff, memory recall, a three-file rename and 13 Windows UI Automation views. The installer was built and hashed. Tests used the extracted portable pair and isolated homes. No extra paid calls were made. The supervised walkthrough, installed live-provider checks, touch, screen-reader testing and sustained-use criteria remain open.

## Installed Windows package and streaming on 9169d4a

An offline npm installation in a separate prefix installed the launcher and Windows platform package. Both executables matched the portable pair byte for byte. The npm `qm.cmd` launcher reported 9169d4a. The `quartermaster.ps1` launcher opened the WebView2 desktop. The global command still reported 6a1ec7d despite both reporting 0.4.8. The NSIS installer was not run.

The installed desktop passed the local provider, extension, skills, MCP, session chain and rename scenarios in `scripts/check-desktop-*.ts`. The rename rejected a stale approval, preserved external work and passed typechecking after both the new edit and Restore. See [ticket 12](extensible/issues/12-manual-check.md) for live checks still open. The 13 Windows UI Automation views passed again. An unnamed native pane occurred in each view. All inspected interactive web controls had names. Visual checks now allocate Edge profiles inside the test sandbox. Ten browser tests passed with 54 assertions and neither the outer test home nor the normal profile directory changed.

**Paired workload.** Each build launched six times with the first build alternating by pair. Each launch ran a first session and a repeat with smooth graphics in WebView2 158.0.4370.61. `bun scripts/bench-stream.ts --desktop --composer` exercised 307 local deltas per reply at a requested 8 ms spacing. All 24 sessions retained the draft, 300 code lines, parsed table cell and end marker. No long tasks were observed. Values below are median milliseconds across six sessions per column. For gaps and input, each session contributes its worst value.

| Measurement | 82fb6fc first | 9169d4a first | 82fb6fc repeat | 9169d4a repeat |
| --- | ---: | ---: | ---: | ---: |
| First text in DOM | 42.5 | 43 | 14 | 16 |
| Key to next frame | 25.5 | 7 | 7 | 7 |
| Key to second frame | 30.5 | 14 | 14 | 14 |
| Gap between frames | 43.5 | 43.5 | 36.5 | 42.5 |
| Gap between text updates | 45 | 47.5 | 52.5 | 63 |
| Pending text | 32.5 | 23 | 27 | 34 |

First-session typing improved in this sample. Repeat updates were less even. One candidate launch took 100 ms to first text and 95 ms to first decode. Its repeat reached a 128 ms decode gap and a 126 ms text gap. Those maxima alone do not establish where the delay occurred. A frame callback also cannot establish physical display latency. This sample does not support a general speed claim.

**Follow-up traces.** The benchmark now compares the provider enqueue interval at the widest decode gap by chunk index, without subtracting clocks in different processes. It also splits the widest gap between DOM text changes at the first intervening decode. Two more launches per build (eight replies) saw 8–9 ms provider intervals at their widest decode gaps of 26–38 ms. Each reply's widest text gap was 41–57 ms, with 22–26 ms before the next decode and 19–32 ms after it. This includes scheduling and intentional Markdown buffering. The original 126 ms pause did not recur. Its cause remains unknown. Keep the same graphics defaults while collecting real-use evidence. The three provider test files passed all 35 cases with 702 assertions after adding the benchmark hook.

## What ran

- The [original 96 trials](token-efficiency/report.md) used GPT-5.6 Luna at revision `25ee34e`. Of these, 90 verified. Both the baseline and the short tool descriptions passed 12 of 12. Short descriptions reduced estimated cost per verified task by 3.1% but increased requests from 166 to 185. The audit checked 1,485 requests and 2,127 stored results. Keep the default until the result generalises.
- The next 20 live sessions used Codex. Rebuilding all 240 requests from those records passed the hash and message checks. Sixteen cross-file tasks accounted for 216 requests, one chief and two workers for 17, and a restore scenario for seven. Prices below are estimates of API-equivalent usage. The subscription's actual billed amount and remaining allowance were not measured.
- The two-model comparison used `10fca35`. Each row contains one run each of rename, signature change, unused exports and type repair. Verification required typechecking, the fixture tests and the task-specific assertion. Timings include contention with other local work.

| Model | Code tools | Verified | Requests | Total seconds | Estimated USD | Run ID |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| GPT-6 Luna | on | 4/4 | 49 | 252.860 | 0.00842946 | `20261212-180023-4464ee` |
| GPT-6 Luna | off | 4/4 | 55 | 192.494 | 0.00773992 | `20261212-180436-160f0c` |
| GPT-5.6 Luna | on | 4/4 | 53 | 229.994 | 0.02418228 | `20261212-180750-aebdf2` |
| GPT-5.6 Luna | off | 4/4 | 59 | 222.632 | 0.02545196 | `20261212-181141-12ca43` |

Only GPT-6 Luna used the rename operation, once. Availability coincided with 12 fewer requests and higher elapsed time. One run per task cannot establish causation, model superiority or a reliable cost saving. Compare the IDs with `qm eval compare` on the machine that holds the records.

**Worker trial.** Chief `20261212-180719-0e5ba5` delegated one translation file each to two Luna workers in separate Git worktrees. Each isolated check correctly failed because the other language was missing. A checkout line ending difference initially blocked acceptance. After the fix both changes were accepted and the combined translations check exited 0. A separate local three-worker test includes cancellation, overlap and discard. No direct live single-agent speed comparison was made.

**Restore trial.** Session `20261212-181657-5c75b0` encountered a new developer commit and changed one file by edit and one via shell. Checks passed. The shell file came back with different line endings during Restore. After the fix, an isolated desktop replay with the local provider restored exact bytes and retained the developer commit. The live subscription run was not repeated. Mixed line endings and custom Git filters warrant caution. Interrupted shell differences require manual review.

## Session switching and unsent drafts · 82fb6fc

**Before.** Four conversations using one model looked alike. At 1,120 pixels wide with Details open, the fourth tab could be fully out of view. On 59f9609, reselecting an earlier tab after automatic continuation redirected to the new session again. The new composer did not recover text typed during the turn.

**Changes.** The strip now shows the task title and status, keeps the selected tab visible when space changes and offers a list of open sessions. Left, Right, Home and End move through the tabs. Closing the selected tab returns focus to its neighbor. Clicking the active tab leaves the exchange mounted. Checked with the drawer and at widths of 720, 410 and 360 pixels.

**Draft behavior.** The app follows an automatic Handoff once if the user is still looking at its source. The earlier tab links forward. Unsent text moves into the empty composer in the successor without becoming a provider message. A manual Handoff can change project or model, so unsent text stays available to copy in the source tab. Save important drafts before closing the tab or app. The tests do not establish persistence after closing.

**Checks.** Typechecking passed. All 136 functional UI tests across 27 files passed with 1,128 assertions against the new executable. On 82fb6fc all six performance cases passed five times each. The 2,000-entry session opened in 380–539 ms with a median of 451 ms. The slowest scroll frame took 7 ms and the longest keypress-to-paint delay was 14 ms at 100 updates per second. The full non-UI suite last ran on 59f9609. Changes to the product since then are confined to the UI. The comparison with other harnesses still needs matched live tasks and developer feedback.

**Extracted Windows build.** The release archive matched the compiled binaries and the unsigned installer matched the packaged output. A scripted provider exercised the 40% Handoff boundary, the new session switcher, unsent text, return navigation and approval of a memory retrieved after restart. The extension tests covered skill invocation, a model-requested skill read, MCP tool discovery, one server start, a denied and an approved write, and steering. All three local provider simulations passed restart, permissions, restore and reconstruction. A TypeScript rename refused stale approval, preserved new edits, passed typechecking and restored the original bytes. Windows UI Automation checked 13 views including focus through Restore. These checks used local services and disposable projects. The live quota and the existing installation were untouched.

## TypeScript navigation and reviewing a rename · 59f9609

**Supersedes 9223807.** Before this fix, saving a caller outside Quartermaster and immediately asking for a rename could give edits for the old lines. On a disposable fixture, applying the proposed edits in memory inserted the new name into a developer comment and an import path. Adding a caller while the permission prompt was visible could leave that file out of the approved change.

**What changed.** The adapter checks local TypeScript, JavaScript and JSON file metadata and notifies TypeScript of external changes, including additions and deletions. It reads each returned file once per response in bounded batches, and reuses the source lines when showing references. The preview rejects edits outside the file, overlapping edits and source changes detected during the request. It checks the project again at approval and still checks the bytes of each proposed target. If a new caller appears, review a fresh preview. The desktop groups recorded changes by path with source line numbers and explicit plus and minus signs. Unexpected patch formats fall back to the full original description.

**Local measurements in milliseconds.** Run `bun scripts/bench-code.ts` from the repository root with TypeScript 7 installed. The same benchmark ran against the adapter at c6e5ed5 and ee589a6. The final review build uses the identical adapter. Each row reports medians of five fresh server lifetimes on this machine with OS caches left alone. Cold includes startup through first references. Warm repeats the same query. Update is the immediate lookup after an external save. Rename measures the adapter's edit calculation only. Grep searches for the same identifier, including nonsemantic matches.

| Caller files | Version | Grep | Cold | Warm (range) | Update | Rename | Fresh immediately | Correct rename |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 32 | Before | 7.8 | 110.6 | 16.2 (15.7–16.3) | 16.3 | 13.0 | 0/5 | 0/5 |
| 32 | Current | 8.5 | 109.6 | 4.0 (3.9–4.7) | 6.8 | 5.2 | 5/5 | 5/5 |
| 512 | Before | 94.1 | 364.9 | 223.5 (218.1–250.8) | 223.1 | 155.6 | 0/5 | 5/5 |
| 512 | Current | 95.8 | 172.1 | 30.1 (28.4–36.3) | 39.2 | 31.5 | 5/5 | 5/5 |

For the larger fixture the old server caught up by the time it calculated edits. The stale lookup itself was still incorrect. The correctness check compares the edited caller with its expected complete text. Use plain search for a one-off text match. Repeated semantic queries benefit from a warm server.

**Trade-off on Quartermaster itself.** A prototype scanned 56 nested worktrees and the Rust build cache. Its first query took 51.4 seconds and two repeats took over two seconds each. We stopped that benchmark and excluded nested Git roots and tagged cache directories. In the same working folder, the two adapters each found 15 references to `typescriptAdapter` across three server starts. Median cold time went from 297 to 330 ms. Median warm time across six queries went from 11 to 23.5 ms. The largest gap between 5 ms timer ticks during those six current queries was 6 ms. This measures the local JS event loop and says little about desktop frame timing. Checking the wider project costs extra when the answer touches few files.

**Scope.** The portable build needs a local project installation of TypeScript 7 for this feature. The inventory skips dependency folders, symlinks, nested Git checkouts and tagged cache directories. A rename target outside the inventory causes refusal. A metadata change in an unrelated project source can also invalidate a preview. Timestamp checks cannot detect every possible filesystem race. Multi-file writes remain sequential. Review the diff and run project checks after a rename.

**Desktop verification.** With `QM_CLI` pointing at the extracted CLI beside the matching app, run `bun scripts/check-desktop-rename.ts`. The real WebView2 window used a temporary home, a scripted local provider and a TypeScript 7 project. With two files in the preview we added a third caller and chose Allow. No bytes changed and no checkpoint was created. The updated preview showed all three paths and five additions and deletions. Keyboard focus and wrapping were checked at 360, 410, 769 and 1,400 CSS pixels. The 768 setting rounded to 769 on this display. After approval the app recorded three checkpoints. The app was closed and relaunched. Restore brought back all three files byte for byte, retaining the developer's comment, Windows line endings and new caller. TypeScript passed before and after the rename and after Restore. The session record passed reconstruction.

**Rapid typing and session history.** Under load, a follow-up could remain in the text box after Enter. The next keystrokes then appended to it. Holding the queue response reproduced the failure on both acceptance and rejection. A submission now clears the input immediately and disables duplicate submissions while waiting. A refusal returns the original text above any new draft. An acknowledgement leaves the new draft alone. A measured zero-millisecond thinking interval now appears in history. Unmeasured intervals stay unknown.

**Local integrations.** On the extracted 59f9609 desktop, `bun scripts/check-desktop-extensible.ts` ran a local extension command and tool with confirmation, choice and input dialogs. It expanded a skill argument and checked a separate skill read requested by the scripted model. A local stdio MCP server stayed stopped until tool lookup, started once, echoed a value and wrote only the approved note. A second note was denied. A delayed queue response left the next draft intact and delivered a steer and a follow-up exactly once in order. The session record rebuilt. The three protocol simulations in `scripts/check-desktop-providers.ts` also passed sign-in, permissions, restart, exact restore, sign-out and reconstruction on this build. All 116 original live sessions replayed offline, with agreement on 1,725 requests and 14,735,298 tokens. None of these checks used additional subscription quota.

**Handoff and memory.** With `QM_CLI` pointing at the extracted 59f9609 CLI, `bun scripts/check-desktop-chain.ts` drove WebView2 with a scripted local provider. The first session recalled a project note, searched for it and read it. With synthetic usage it stayed open at 71,999 tokens and continued automatically at 72,000, exactly 40% of the default 180,000-token cap on this 200,000-token model. The next session received the Handoff and the two open tasks. The completed task stayed behind. The retrospective showed the proposed file diff before any write. Accepting it recorded its source, approval and verification dates. After a full desktop restart, a separate session recalled and read the saved note. All three records passed hash and per-message reconstruction checks.

**Build verification.** Typechecking passed. All 1,613 functional cases passed on 59f9609 across 185 unique files in four groups with 10,795 assertions. Seven files are evaluation fixtures. The last file contains six performance tests run five times with Edge and the extracted CLI after the functional tests finished. This gives 1,619 distinct cases across 186 files. On 59f9609 all 30 isolated performance checks passed. The 2,000-entry session opened in 428–669 ms with a median of 463 ms. The slowest scroll frame took 14 ms. The longest keypress-to-paint delay was 13 ms at 100 streaming updates per second. Opening times in run order were 669, 622, 463, 450, 428 ms. An intermediate run found a temporary folder still locked by TypeScript during cleanup. The test now allows shutdown to complete while retrying temporary Windows locks. The 14 code-tool cases passed five consecutive runs under load. Separate failures in message queuing and the saved thinking time led to the fixes above. The packaged app passed 13 Windows UI Automation views, restart and draft retention, graphics preference persistence, and the separate ignored-path and line-ending Restore checks. ZIP contents and unsigned installer matched the build outputs. The existing installation was left unchanged.

## Restore, sign-in and archived sessions · 9223807

**Use this build for new trials.** In a disposable repository, changing `.gitignore` exposed an existing `notes.log`. The old shell checkpoint called it new and Restore deleted it. A second case replaced mixed line endings with a guess. A third lost the original CRLF endings of a clean file. These defects affected what was written to disk. Review older sessions manually if a command changed ignore rules, filters or line endings. Upgrading cannot recover evidence missing from those records.

New snapshots remember ignored paths in memory without reading the ignored contents. Restore skips newly exposed paths and marks them for review. It compares the Git checkout and index size, recovers uniform conversions when the evidence agrees, and skips uncertain originals. A stale index or a same-length transformation by a custom filter can still conceal a difference. Keep independent backups for important work.

In the extracted desktop after restart, the keyboard preview skipped `notes.log` and `mixed.txt`. Escape wrote nothing. Confirmation restored `.gitignore` and the original bytes of `uniform.txt`, removed the genuinely new file, and retained a separate developer commit. The record contained one restore. A separate four-launch check preserved drafts through F5, Ctrl+R and reload, and verified persistence and clearing of the graphics preference.

**Time spent checking changes.** The scanner reuses the Git index listing and avoids two subprocesses per new file when the listing is complete. The median time to record 24 changes fell from 2,223 ms on d202b24 to 509 ms on 9223807, a 77.1% reduction. Checking an unchanged project took 148 ms, up from 138 ms. The fixture includes 200 tracked text files, 200 ignored outputs, eight edits and 16 new files. It checks the stored hashes. Times are medians of five warm runs after discarding the first. The changed time covers the post-command snapshot and comparison. The idle time covers both snapshots and comparison. These are local Windows measurements, excluding model and command time. Reproduce with `bun scripts/bench-shell-scan.ts`.

**Provider checks.** With `QM_CLI` set to the extracted CLI beside the desktop executable, `bun scripts/check-desktop-providers.ts` used isolated local servers for Anthropic, Copilot and Codex. Each received five requests. Sign-in, notification of a new commit, denial, approved edit and shell operations, restart, exact restore, record reconstruction and sign-out passed. The test also checked that fixture secrets were absent from the UI, JSON API responses and session records. This exercises protocol handling. Live account behavior and installed-app integrations still need separate tests. Replaying the original 116 records offline again verified 1,725 requests and consistent token totals. No additional live calls were made.

**Desktop interaction.** Opening the drawer at a window width of 1,133 pixels left about 350 pixels for the session. The amount and request links disappeared and labels overlapped. The new layout uses the space available to each pane. Tests checked cost, request details and tool totals at 360, 410, 768, 960, 1,133, 1,400 and 1,920 pixels. Session endings now use plain language. Windows UI Automation checked control names and focus in 13 states, including all seven drawer tabs, the preview, cancellation, confirmation and Settings. This does not measure speech output.

**Model changes.** The first run on `e6ce049` had 1,603 passes and one timeout. Enter could arrive before the server confirmed the model change while Send still looked ready. The composer now signals that the switch is pending and disables Send. An early Enter leaves the draft intact and never queues it. A delayed-response test checks this separately from the ordinary keyboard test. Both passed five consecutive runs under load.

**Release checks.** Typechecking passed for the engine and UI. The full functional run against the release CLI covered 185 unique files across four groups, including seven evaluation fixture files. Of 1,605 tests, 1,604 passed on the first run (10,759 assertions). A continuation test expected the former lowercase “session ended” where the user now sees “Session ended by user”. Commit `5035ffb` checks the exact new wording and strengthens the cancellation assertion. Both affected files passed on rerun (26 tests, 210 assertions) with identical binaries. All 1,605 functional cases therefore have passing results. The remaining file contained six performance cases. Running each five times with the extracted CLI and Edge gave 30 passes and 80 assertions. This brings the total to 1,611 distinct passing cases in 186 files. The session opened in 555, 449, 377, 434 and 440 ms. Across all runs the slowest scroll frame took 7 ms and the longest keypress-to-paint time was 13 ms during a reply streaming 100 updates per second. This measures local rendering after streaming begins. Cold graphics performance and live provider latency are separate questions. The CLI and desktop executables in the ZIP matched their build outputs. The unsigned installer matched the NSIS output. The tests used the portable build and left the installed copy unchanged.

## Recording usage, memory and keyboard access · efb69ac and 124c2f7

**What changed.** The Usage view shows how many replies and tokens have a price. Expand the row to see request bytes, retries and failures. Missing usage on a failed request leaves its cost unknown. A price of zero still counts as priced. The same accounting works for a single session, delegated work and Handoffs. At 410 pixels the worker total used to extend past the right edge. Two lines now keep the name, status and cost in view. The layout checks exercise 360, 410, 768 and 1,400 pixels.

**Offline audit of the original live records.** All 116 passed request reconstruction. For each session, the Inspector's total of sent and output tokens agreed with the recorded turn totals. The 1,725 responses have prices for all 14,735,298 tokens, including 11,349,120 cached input tokens. All prices are API-equivalent estimates. No trial was repeated. None of the live requests failed at the transport level. The evaluation classified five of the six unverified context trials as regressions and one as a false completion claim. Separate local tests cover a failed request with no usage followed by a successful retry.

| Saved sessions | Requests | Request bytes | Input excluding cache | Cache reads | Output |
| --- | ---: | ---: | ---: | ---: | ---: |
| 96 context trials | 1,485 | 85,186,301 | 2,936,605 | 10,720,384 | 170,187 |
| 16 cross-file trials | 216 | 7,314,366 | 239,817 | 609,920 | 19,332 |
| Chief, two workers and Restore | 24 | 238,507 | 19,133 | 18,816 | 1,104 |

There were no reported cache writes. Bytes describe the recorded request bodies. They exclude network framing and responses.

**Project memory.** Search and retrieval describe approval, conflicting evidence and stale recipes. A file edited in place can retain its size and modification time. The index now revalidates older rows, and explicit recipe reads and selected recall results verify the current bytes. The upgrade test preserves existing Handoffs and usage history. A scoped search also checks for conflicts declared outside its result set.

The local script `bun scripts/bench-memory.ts` uses the returned document or project files to find the same validation command. It runs in isolated homes with a scripted provider. This demonstrates a way to avoid two lookups. It does not measure how often a live model will choose it.

| Recipe | Tools to find the command | Requests | Request bytes |
| --- | --- | ---: | ---: |
| Absent or retired | Three file reads | 4 | 28,942 |
| Approved and current | One memory lookup | 2 | 16,881 |
| Stale | Three file reads | 4 | 35,542 |
| Unapproved | Three file reads | 4 | 35,534 |

The current recipe reduced bytes by 41.7%. Stale and unapproved material added about 6.6 kB over the absent case, so retire obsolete recipes. Every scenario returned the correct command and passed record reconstruction.

| Documents | Open index (ms) | Index bytes | Search (ms) | Get (ms) | Detect changed script (ms) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 21.6 | 57,344 | 3.3 | 3.1 | 5.7 |
| 100 | 40.2 | 143,360 | 8.6 | 8.2 | 6.3 |
| 1,000 | 192.0 | 933,888 | 22.2 | 22.1 | 22.7 |

Search and retrieval are medians of ten warm calls at each size. Index creation and invalidation each have one observation. Total index file size was unchanged at the end of each run.

**Windows accessibility.** With the earlier build, Windows UI Automation showed focus on the document when Restore replaced the list. The model name and status ran together and both Copy path buttons had the same accessible name. On the new build, the preview heading receives focus first. Escape and Cancel return to the control that opened it. Confirming once returns to Changes. The tab includes the model, status and session title or ID. Open and Copy path identify the target. A failed preview leaves the list available for a retry. A test forces a 503, then clicks twice on both the retry and the confirmation. The server receives one retry and one restore.

Windows UI Automation checked the extracted app across 13 states, including all seven drawer tabs, preview, cancellation, confirmation and Settings. The unnamed native host pane contained a named document. All visible, enabled, focusable action controls inspected had names. This verifies information exposed to Windows. Screen reader speech and real touch input remain open.

**Build checks.** The earlier `33546cd` executable passed 1,595 tests in 185 files. On `efb69ac`, 1,597 tests passed in three groups covering 185 distinct files with 10,673 assertions. These included the seven generated evaluation fixture files. The 186th file, UI performance, ran separately.

In the first five isolated runs on `efb69ac`, 22 of 25 checks passed. On the fourth run, opening a nested edit diff timed out. The shared browser closed and the next two checks failed. A new test activates eight edit cards as soon as they appear. On that build one closed again because a deferred initialization reset the click. `124c2f7` keeps each reader choice until the next global details command. The expanded test covers both immediate activation and Ctrl+O. No timing thresholds were raised.

The follow-up build `124c2f7` changed only the UI and its tests. We reran all 28 UI files against the extracted CLI. A composer test originally searched for a partial label that also matched the new session tab title “first message”. After switching to the exact Message textbox role and name, all eight composer tests passed on the same executable. That leaves 129 distinct functional UI tests passing. Across the suite, 1,469 non-UI cases on the unchanged backend, 129 final UI cases and six performance cases give 1,604 distinct passing checks. Repeats are excluded. These counts combine the two revisions.

The CLI and desktop executable matched the release directory after extraction. The unsigned installer matched the NSIS build output and was not installed. Four more launches with an isolated local provider checked draft retention through reloads, exact file restoration with a separate developer commit, reopening the session and saving and clearing the renderer preference. The installed app and the original live records were left unchanged.

The final five isolated runs on `124c2f7` passed all 30 checks. A 2,000-entry session opened in 498, 474, 463, 495 and 448 ms (median 474 ms). The longest scroll frame in each run took 7 ms. Worst keypress-to-paint delays were 10, 12, 13, 13 and 11 ms while streaming 100 deltas per second. The local budgets are 1,000 ms to open, 50 ms per scroll frame and 50 ms per keypress. These measurements used Edge against the extracted CLI on this Windows machine. Native WebView2 was checked separately for interaction and restart behavior.

## Worker review · 33546cd

**Why the review changed.** A reproduced stale preview returned success after the file in the worker changed. A failed startup could leave a job missing from the list. The Workers tab now counts each path once, identifies jobs that could not start, shows conflicts and distinguishes the chief's verification from each worker's checks. Discard focuses No and Escape cancels the prompt. The desktop test exercised a real edit between preview and confirmation and confirmed the refreshed content. Separate layout checks covered 410, 768 and 1,400 pixel widths.

**What confirmation covers.** The core compares the sorted Git paths and the SHA-256 of both versions of each changed file when accepting or discarding. Confirming twice produces a single accept and check. Discard invalidates outstanding previews. API clients need the worker's `revision` from the combined view alongside `workerId` for discard. Review covers working files relative to the starting commit and non-ignored new files. It does not capture separate index-only changes or ignored files. Discard removes the whole worktree, including ignored files. Avoid editing a worktree during confirmation. The filesystem is not locked against external writers.

**Reading a diff.** In a temporary Git repository with eight modified and sixteen new text files, the previous implementation took 1,404, 1,382, 1,375, 1,585 and 1,394 ms to collect the files. The revised implementation took 238, 272, 276, 296 and 280 ms. Each series excludes one warmup. The median fell from **1,394 to 276 ms**. The new code skips base lookups for new files and reads up to four tracked originals together. Every read checked both sides of the change. `bun scripts/bench-worker-files.ts` repeated the check at 267 ms median. These times exclude rendering and model work.

**One session or two workers.** `bun scripts/bench-workers.ts 4` replayed the worker review summary and its tests on the packaged CLI. A local provider wrote identical source and test bytes in small temporary Git projects, alternating which mode ran first. There was no inference or remote latency. Each delegated run put the implementation and tests on separate branches, checked both, reviewed each patch, ran the chief's checks after each acceptance and then removed both branches. All eight final states passed the same tests and record replay. Timing starts with the task message after the core and session start. The cleanup column measures the two discard calls. CPU and peak working set cover the core process lifetime, excluding Git, test subprocesses and the desktop.

| Median of four runs | Requests | Request bytes | Checks after baseline | Report | Time to verification | Cleanup | Core CPU | Peak memory |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Single session | 3 | 27,444 | 1 | 1.26 s | 1.365 s | 0.00 s | 0.69 s | 96.9 MiB |
| Chief and two workers | 6 | 49,987 | 4 | 3.17 s | 5.210 s | 0.70 s | 1.59 s | 99.4 MiB |

For this small, coupled change, keep one session. Splitting the test from its implementation adds checks and the worktrees cannot verify independently. Use delegation where the jobs can be checked on their own. This comparison measures local overhead. The two-model feature trial on Quartermaster's own repository with a matched solo run is still open.

**Release checks.** The extracted CLI passed 80 tests in 15 files with 627 assertions. A test initially assumed concurrent workers start in job order. It now checks worker identity and depth in the documented order by recorded start time, with job number breaking ties. A separate regression covers job 2 starting first. The native app passed four launches, graphics setting changes and restart, draft retention and byte-exact restore with a separate developer commit. Both executables matched the release files by SHA-256. The unsigned installer was built and hashed only. The full suite was not repeated on this build.

**Responsiveness.** Five isolated Edge runs against the extracted CLI passed all 25 checks. The 2,000-entry session opened in 473, 539, 515, 500 and 492 ms. Every run's slowest scroll frame was 7 ms. Worst keypress to paint took 13, 14, 13, 13 and 14 ms while streaming. Each run preserved the final Markdown and draft. The native graphics comparison below used the earlier build.

## Desktop rendering and Settings · 43cd611

**Decision.** Use Smooth streaming by default for this Windows build. The main window requests the GPU renderer without Skia Graphite. System default is available under Settings → General → desktop.graphics, or for one launch with `quartermaster.exe --system-graphics`. The choice is user-only. The window honours existing WebView2 graphics switches and restores its original environment before launching the sidecar.

**Evidence.** The packaged app ran in six clean profiles with WebView2 158.0.4370.61 on a GeForce RTX 3090, driver 32.0.16.1692. Three paired comparisons alternated the launch order. Each window used the same simulated provider, 307 streamed pieces, two new sessions and a 54-character draft typed while each reply arrived. Both modes kept GPU rasterisation and compositing enabled. Each session verified the full 300-line code block, table cell, draft and event count. Times are milliseconds. The first-text column measures when text reached the document. The key columns measure the worst time to the next animation frame. The scroll column measures the worst frame during a separate 138-step traversal.

| Mode | First text | Key, first reply | Key, repeat | Largest frame gap, first reply | Largest text gap, first reply | Scroll |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| System 1 | 88 | 109 | 7 | 230 | 118 | 7 |
| Smooth 1 | 90 | 9 | 7 | 39 | 48 | 7 |
| System 2 | 170 | 145 | 7 | 218 | 175 | 7 |
| Smooth 2 | 148 | 7 | 8 | 66 | 42 | 7 |
| System 3 | 99 | 122 | 7 | 247 | 137 | 7 |
| Smooth 3 | 91 | 8 | 7 | 48 | 44 | 7 |

The first reply's median worst key dropped from 122 to 8 ms, and its median worst text gap fell from 137 to 44 ms. Median time to first text was 99 and 91 ms respectively, with a wide spread. One frame gap still reached 66 ms. No run here establishes performance across all hardware.

Over both replies and the scroll, median aggregate CPU time across the eight app processes was 9.125 s for System and 6.063 s for Smooth. Windows GPU engine running-time deltas summed to medians of 186 and 89 ms. These counters can overlap. They measure activity, not wall time. Median final private memory was 512.9 and 488.2 MiB, with 55.9 and 38.0 MiB of dedicated GPU memory. These snapshots are not peaks. The settled code retained its line positions and remained legible in both screenshots. Pixel values differed around the glyphs. The earlier diagnostic with GPU rasterisation disabled also reduced input delay, but used more CPU and GPU engine time than the selected renderer.

To repeat the timing comparison from the repository, point `QM_CLI` at the extracted `qm.exe` beside `quartermaster.exe`. Run `bun scripts/bench-stream.ts --desktop --composer` and then repeat with `--system-graphics`. The benchmark uses a temporary home, a local provider and a separate WebView2 profile. The Windows resource counters and screenshots were gathered separately. An additional smoke check of the repository command measured 22 ms for the first reply’s worst key in Smooth and 99 ms in System. A separate headless Edge diagnostic with the feature disabled still reached 53 ms. Those checks use a different launch and sampling sequence and are excluded from the paired medians.

**Settings and restart.** General previously required 506 pixels of horizontal scrolling at a window width of 1,180 pixels. At 410 pixels it required 995. The new tests check actual field and button positions and scroll width in all eight sections at 360, 410, 720, 960, 1,180 and 1,360 pixels. Search preserves unsaved edits. Clearing a value restores the effective editor value. The packaged app switched modes after restart and reverted after clearing the preference. Both Rust tests passed. The matching CLI passed 97 checks in 11 focused files with 724 assertions. The earlier full suite was not repeated for this build.

## Build and regression evidence

The development runs exposed stale executable and newly added test mismatches, rounding of scroll targets, tool-description length drift and changed Bun failure output. For the clean comparison, tests used the compiled CLI at `6ac09cf` and isolated test homes. Across 183 distinct files, 1,554 tests passed in groups, counting the five repeated tool budget checks once. This includes fixture tests and the subsequent keyboard screenshot check. No live provider was needed for these suites.

The earlier `fd4376c` build missed its opening and scrolling budgets under load. One of three isolated scroll runs also exceeded 50 ms. The new build defers the contents of older folded turns until they are opened, keeps expanded diffs across updates, and avoids duplicate context and verdict requests. Instrumented samples on the same 200 turns showed 2,871 initial DOM elements instead of 9,405 and eight tool cards instead of 800. The scroll height stayed at 40,084 pixels. A history regression run passed 96 checks in 13 files.

On the extracted `43cd611` build, five isolated runs opened the 2,000-entry session in 498, 510, 536, 494 and 387 ms. Each run’s slowest scroll frame measured 7 ms. Each run’s worst keypress-to-paint time was 13 ms. All 25 checks passed. The workload also verifies historical diff expansion, exact final Markdown after a burst of 300 code lines and an intact draft. These are local measurements with unchanged limits of one second for opening and 50 ms per scroll frame or keypress. Performance under background compilation and on other machines can vary.

**Recovery and review.** The earlier `33f7a2e` CLI passed all 111 focused checks across 14 files, including worker acceptance, session recovery, the layout and checkpoint retention. A test killed a disposable command after a real write to a dirty file, edited another file before continuation and checked both diffs. Neither was attributed to the agent. Restore left both untouched. The desktop also offers an opt-in preview for matching portions of a conflicted file. A later save invalidates that preview. Separate 410-pixel checks covered keyboard selection, collapsed navigation and review-only differences.

The extracted ZIP for `43cd611` matched the packaged executables by SHA-256. In the real WebView2 window a local provider exercised edit, shell, Restore and history after exit. F5, Ctrl+R and native reload retained a draft. The unauthenticated sessions endpoint returned 401. The desktop process exited cleanly on all four launches. The unsigned NSIS installer was built and hashed but was not run over the developer's installation.

The `8a84397` CLI passed all 144 focused tests across 16 files, with 1,039 assertions. This includes changing models by keyboard, automatic reselection after the evidence changed, rejecting a mismatched run with no provider call and retaining the draft. The desktop tests check that an insufficient budget raise is refused. A separate narrow-screen check used simulated taps and inspected the accessibility tree for the Auto choices, currency, new limit and actions.

The `8a84397` release run covered 1,586 cases across 184 distinct files, counting the five performance cases once. It ran in groups against matching compiled executables, including the seven evaluation fixture files. 1,585 passed and one failed. A crash was reported but the temporary browser profile remained after ten seconds. This repeated twice in three attempts. Holding a Windows file handle open for 350 ms reproduced the failure deterministically. Bun's built-in removal retries returned before the handle was released.

Build `8f31219` added explicit retries with an eight-second deadline. A persistently locked profile remains eligible for a later sweep. The locked-file regression and the original crash-and-restart case both passed three consecutive times. The rebuilt CLI then passed all 32 focused tests across seven files, including the new regression, for 254 assertions. The full set of 184 files was not rerun after this fix.

## Local performance

Use `bun scripts/bench-inspector.ts` for Inspector attribution and `bun scripts/bench-local.ts` for storage, project memory, TypeScript and local Edge. Both create synthetic inputs. The latter uses an isolated temporary folder and loopback server. Its CPU and peak RSS counters cover Bun only. Child processes are included in elapsed time. The measurements here were taken while other tests were running.

| Workload | Observed result | Interpretation |
| --- | --- | --- |
| Inspector, 2,000 pairs | 49.43 → 3.38 ms median | A sorted lookup replaces repeated scans of subsequent requests. |
| Inspector, 10,000 pairs | 1,087.1 → 13.8 ms median | Seven measured passes after warm-up. Ranges 1,008–1,305 and 11–23 ms. This measures one computation only. |
| Shell log, 25,000 lines | 1,200,013 bytes stored, 5,087 shown | Seven samples. Median store 13.89 ms, preview 1.24 ms and retrieve 4.92 ms. The final error remained visible and retrieval exactly matched the input. |
| 101 project memories | 4.73 ms initial refresh, 0.30 ms median lookup | Changing the build script invalidated the verified recipe. A flag calls for review and does not revoke command permissions. |
| 101 TypeScript files | 452 ms first reference search, 74 ms warm median, 12.7 ms literal scan median | One edit reduced references from 201 to 199. Use a literal scan for an unambiguous string and semantic tools when symbol identity matters. |
| Local 1024 × 768 page | 975 ms first Edge startup, 56-byte snapshot, 6,899-byte PNG | Seven samples. Median text snapshot 6.27 ms and PNG capture 35.05 ms. Base64 expanded the image to 9,200 bytes. This measures local data only. |
| 2,000-entry exchange | See the five packaged runs above | 100 streamed deltas per second, a 200-turn history and a separate burst of fragmented Markdown. |

**Heavy streaming on earlier builds.** Three cold Edge runs per version used 300 code lines, fragmented Markdown, a table and 54 typed characters. During the final 30 keystrokes, worst delays fell from 24–28 ms to 7–9 ms. Across the entire run, cold worst keys rose from 108–166 ms to 135–192 ms. First visible content took 33–35 ms before and 36–52 ms after. A trace showed long GPU tasks and the candidate had no recorded long main-thread task in these runs. With acceleration disabled the candidate's worst key was 16–18 ms. That diagnostic does not establish every user's cause. Hardware acceleration remains unchanged. Keep the cold case open and measure it in real work.

**Heavy streaming on the routing build.** In three isolated Edge runs using the extracted `8a84397` CLI, first text reached the document in 28, 25 and 33 ms. The slowest key in each run took 114, 114 and 90 ms to reach its first animation frame. All three slowest keys over the final 30 keystrokes took 7 ms. These use a one-frame proxy and a cold 300-line code reply. The 2,000-entry benchmark above uses two frames and measures typing after plain text has started arriving.

To reproduce this workload, run `bun scripts/bench-stream.ts --composer` from the repository. Set `QM_CLI` to the absolute executable path to exercise a package. A disposable local provider sends 307 pieces eight milliseconds apart. The script times decoded text, changes in the document, animation frames, long tasks and keyboard events. It verifies the complete code block, a parsed table cell and all 54 draft characters before reporting. The first and repeat sessions share the same Edge process. Omit `--composer` to start the reply through the local API. The optional `--graphite-off`, `--raster-off` and `--software` flags affect only the test process. A document mutation or a frame callback cannot tell us the exact time pixels reached the display.

The preceding portable build (`8f31219`) replayed one isolated pair per graphics setting in Edge 158. Each pair used a new process and a typed initiating message. Times are milliseconds. The last two columns measure the worst time from a key event to the next animation frame in each of the two sessions.

| Diagnostic | First text | Largest gap between decoded events | Largest gap between text updates | First reply key | Repeat reply key |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 43 | 117 | 118 | 109 | 7 |
| GPU rasterisation disabled | 30 | 28 | 41 | 12 | 7 |
| GPU disabled | 32 | 26 | 35 | 16 | 16 |

All six replies preserved the code, table and draft. Fully disabling GPU acceleration reduced visible updates from 270 to 140 on the first reply. These diagnostics led to the newer comparison above, which keeps GPU rasterisation enabled. The decoded-event gap measures what reached the page's event handler and cannot isolate provider or transport time.

A separate packaged WebView2 test typed the opening message and repeated the same workload in fresh test profiles. Under concurrent testing, the default first reply had worst key-to-frame waits of 163 and 202 ms, falling to 7 and 8 ms in repeat sessions. One diagnostic with GPU rasterisation disabled had an 11 ms worst key on the first reply. One with GPU disabled had 8 ms. Removing motion, shadows or the custom font in Edge did not reliably help. There was no recorded main-thread task above 50 ms in these WebView2 runs. These earlier measurements motivated the comparison with Graphite disabled in the app. No system-wide graphics settings changed.

## Desktop review by surface

| Surface and controls | Decision and evidence |
| --- | --- |
| Sessions, sidebar, new session, folder picker and tabs | Simplify the empty state and compact navigation. Three open tabs retain drafts and one stream each after F5 and Ctrl+R. Navigation closes on Escape and returns focus. |
| Providers, login links, model menu and settings | Keep explicit sign-in, per-setting sources, preview and pinning. Local fixtures cover login, failure, settings persistence and model controls. The complete provider onboarding walkthrough remains open. |
| Live exchange, past session, turns, Markdown, tool cards and tasks | Group streamed updates per frame and highlight settled code. Recheck final content, table boundaries, reading position and keyboard latency. Keep the heavy cold-start exception visible. |
| Composer, context meter, Stop, steering and queue | Guard against double submission while stopping and retain the draft. Use labeled controls and keep steering distinct from a queued follow-up. |
| Dialogs, permissions, budget decisions, workflow gates and worktree offers | Keep scope, cost and destructive actions explicit. Local tests cover denial, limits, approval on Handoff and conflict paths. Check keyboard focus around new prompts during real use. |
| Details drawer, Usage, tree totals, Inspector and repricing | Wrap analysis tabs and use arrow keys, Home and End. Group per-turn counters in compact panels. Keep missing prices visible, flag repeated reads and distinguish actual usage from attribution estimates. |
| Changes, diffs, workers, checks and browser evidence | Keep preview before Restore. Review matching hunks and open existing conflicts in an editor. Separate interrupted shell differences from changes eligible for Restore. Verify the merged state through the chief. Load local screenshots on expansion and preserve console evidence. |
| Handoff, continuation, project memory, proposals and suggestions | Keep source sessions, pending approvals and stale markers visible. Keep human control over accepting or retiring knowledge. |
| Evaluation runs, shared notices, update banner and recovery | Keep links to records, explicit pending or unknown states and user-initiated updates. Do not count a skipped or stale check as passing. |

A local Edge pass used 410, 720, 960, 1,133 and 1,360 CSS pixels with 150% scaling, reduced motion, light, dark and forced colors. It checked the exchange's page width and controls. A narrow drawer screenshot exposed colliding headers even when the overall page fit. The regression test checks actual cell widths and the message. The visual lint pass reported three existing side borders on quoted text, merge conflicts and stale-memory explanations. They remain as semantic cues alongside text.

## Local routing and spending checks

The two saved Luna runs above each verified four of four. Offline replay assumed both logins were available and used a synthetic 500-token draft. With no prior context all objectives chose GPT-6 Luna at a notional $0.002157 per verified task. With 45,000 potentially reusable tokens on GPT-5.6 Luna, Balanced stayed at a notional $0.007046 and Economy and Quality switched at $0.006657. This checks the decision rules. It does not establish a better model or a real cache hit.

After the six examples, 100 in-process Balanced rankings including local file reads took 0.44 ms median, 1.14 ms at p95 and 3.33 ms maximum. This excludes login checks, prompt construction, opening the winner's connection, queueing and generation. Manual skips ranking. No additional live sessions were used.

Hard budget tests exercised simultaneous local processes, shared workers, retries, unknown prices, interruption and explicit raises. The focused development run passed 114 tests across 12 files. Reservations use conservative ceilings and can pause work early. This is local accounting within one Quartermaster home, subject to the configured prices, limits and available records. It cannot guarantee provider billing or remaining subscription quota.

**Limits.** These are grouped dispositions and automated cases. Physical touch, a screen reader, user recognition of controls, the developer's uninterrupted walkthrough and sustained use still require observation. Cross-process limits and automatic routing have local coverage only. Crash comparison covers interrupted foreground shell calls in Git with an intact checkpoint on the same branch and commit. Background jobs, missing checkpoints and edits made during downtime need manual review. See the [single roadmap](roadmap.md) for the acceptance criteria.
