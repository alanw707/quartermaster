# 04: Head and tail on the shell call

**What to build:** spec section 5. `shell` gains `head?` and `tail?`; new sessions only.

**Blocked by:** 03

**Status:** done

**How it was built:** the shell tool only gained the two arguments in its definition. The slicing is a preview rule, `slice`, asked before `preview`: the command runs and reports in full, the store keeps all of it, and the rule shows the lines asked for. No change to the shell runner, the store or a provider adapter, which is the milestone's acceptance test for a new rule. The definitions' budget rose from 3,600 to 3,850 characters for it (214 characters, about 54 tokens a request).

- [x] `tail: 20` sends 20 lines plus the count not shown and the path; the stored output has all of it.
- [x] A continued session from before this ticket sends its recorded shell definition and runs its recorded rules (ADR-0006; a record with no `previewRules` reads as `["cap"]`).
