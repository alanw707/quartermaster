# 13: The command center, over what already runs

GitHub: #288

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** a screen that shows every running, waiting, stuck and finished job from the records and events that exist today, and lets you talk in one conversation.

**Blocked by:** none

**Covers stories:** 1, 5, 12

**Status:** in progress on `feat/agent-team-060`. The entry point is **App menu → Command center**. Active conversations use the existing session controls. New conversations use the normal project and permission setup. Lead mode and job summaries belong to tickets 15 and 18.

**Evidence:** `test/command-center.test.ts`, `test/ui-command-center.test.ts`, `test/center-report.test.ts`. The feed reconstructs starts, turn boundaries and current outcomes. Transient prompts that were never recorded cannot be reconstructed after restart. Live worker steps were verified on the same server with the chief tab closed. Reconnect, report errors, the project picker and recovery are covered. The separate-process test verifies activity from a second server.

- [x] A view beside the existing ones (`ui/state/route.ts`), with the parts in the spec's table: conversation, Agents, Live feed, Tokens today, Models, Focus. The core is a plain circle with the sentence until ticket 14.
- [x] One module works out each job's state and the sentence. Everything on the screen reads it. It is a pure function with a test for each state and for mixes of them.
- [x] It shows today's workers and sessions, before any of the lead tickets: work started elsewhere appears too.
- [x] No polling, no Git call per row, no model request. Tested by counting requests while it is open.
- [x] Each job has a title, its latest step or activity, and its state in words and an icon as well as a colour.
- [x] The feed lists changes of state only, newest first, and survives a reload because it is read from the records.
- [x] Tokens today counts every project, and says so. With no daily budget it shows the number alone, without a ring.
- [x] A project picker chooses the conversation. A job from another project says which.
- [x] Focus hides the panels and is remembered. What needs you is still in the sentence.
- [x] Empty, loading, disconnected and error states. A lost connection is said plainly and never looks like idle.
- [x] From 320 px to 1920 px. Narrow screens show jobs as a row to swipe.
- [x] **Sessions** opens today's app. Its tabs and drafts are untouched.
- [x] Its styles are in their own file, loaded with the view, under 40,000 bytes.

**Notes:** Take the look from the prototype, not its code. Its replies and job splitting are scripted.
