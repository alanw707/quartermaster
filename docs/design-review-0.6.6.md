Method: dual-agent (A: /root/app_critique · B: /root/app_evidence)

# Quartermaster 0.6.6 design review and retrospective

The independent baseline scored 27/40. The closing assessment is 34/40. These are design judgments, not user research. The two reviewers assessed the baseline independently. The implementation and final assessment used their evidence and fresh native checks.

## Five passes across the application

1. **Information hierarchy.** Compared first run, project selection, sessions, project stories, active chat, workflows, job history, Settings, Usage and Inspector. The common problem was competing status and action text. Kept the centered globe and the current project visible. Renamed cross-project usage to Agent usage. Standardized measurement figures, heading wrapping and text selection.
2. **Layout and responsive behavior.** Compared the main window and narrow panes. At 320 × 640 the conversation had only 120 px and Send extended 11 px below the viewport. The shorter globe treatment gives space to the composer and to decisions. The regression test checks the bottom and right edges of the composer. The workspace can still be expanded for long diffs or previews.
3. **Interaction and recovery.** Followed navigation between job reviews, projects, sessions and history. Job corrections and unsent stories now survive navigation within the window. A finished job requires a separate choice before a steering draft can become a new correction. Confirming a specific preview can wait for the session to become idle. Leaving the review cancels that intent.
4. **Accessibility and trust.** Reviewed keyboard access, permission forms, worker selection, controls, settings, themes and reduced motion. Grouped actions by job, added target descriptions and improved forced-color focus. Desktop requests require a new typed answer. A mismatch leaves Allow once disabled. Deny and Escape both work. No standing desktop grant is offered.
5. **Evidence and verification.** Traced turn costs to Inspector, checked unavailable-history recovery and reviewed the app after changes. Session Usage links to the selected turn and can retry failed context history. Checked Windows WebView2 at 1366 × 768 dark and 320 × 640 light with reduced motion for start, new session, projects, storage, settings, providers, suggestions, sessions and Command center. Used separate interactive tests for worker controls, acceptance, previews, workflows and inspection. The visual sweep used a disposable profile and an existing native host with the candidate core.

| Heuristic | Baseline | Final | Remaining constraint |
| --- | ---: | ---: | --- |
| Visibility | 3 | 4 | Several actions can still be active at once |
| Familiar language | 3 | 3 | Worker and job are still distinct terms |
| User control | 2 | 3 | Drafts in memory do not survive closing the app |
| Consistency | 2 | 3 | Job details and the picker have different stop flows |
| Error prevention | 3 | 4 | A window may change after human approval |
| Recognition | 2 | 3 | Advanced settings depend on search |
| Efficiency | 3 | 4 | Long history loads on demand |
| Minimalism | 2 | 3 | Nested scrolling remains possible in long reviews |
| Recovery | 3 | 3 | Approval is intentionally tied to one open review |
| Help | 4 | 4 | Native assistance still needs a user present |

The Impeccable source scan reported nine warnings, several on the same activity indicator. Kept purposeful state motion and semantic quote and failure markers. The detector did not establish accessibility compliance. Screen reader and high-contrast hardware testing remain open.

## Retrospective

A simulated image passed even though a live Windows target missed by seven pixels on the first attempt. Pointer movement was also observed, so that miss alone cannot establish the cause. The helper now checks for a stable pointer and verifies physical coordinates before sending a click. A guarded layered window reported exactly one click at each of (960, 270), (1920, 540) and (2880, 810) on a 3840 × 1080 primary display. This covers one configuration. It does not guarantee alignment after another window takes focus or on every scaling and monitor combination.

Keep a live target check alongside synthetic pixel checks. Preserve the disposable native approval check in scripts/check-desktop-control.ts and the narrow composer regression test. Use a new opt-in session for desktop control and keep credentials off the primary display.

Questions skipped: The requested five passes and release already set the scope.
