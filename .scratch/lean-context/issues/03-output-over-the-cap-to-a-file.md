# 03: Output over the cap goes to a file

**What to build:** spec section 4. The rule `preview` replaces `cap` for new sessions: the start and the end of the output, its totals, and the full output's path. A failed result (an error, or a non-zero exit code) keeps more of its end. `read` and the search tools may read the session's own outputs folder with no permission prompt; `write` and `edit` cannot write there.

**Blocked by:** 01, 02

**Status:** done

**Changed from the spec while building:**

- grep, find and ls keep their own notice, with no path. They stop collecting at the cap, so there is no full output to point to.
- `details.shown` also records the stored output's `path`. The rule tells the model the path, so a replay uses the recorded one and still reproduces the result after the store has moved (a new `QM_HOME`, or a record restored from the trash).
- A large `read` keeps the cap (its start, whole) until ticket 06 gives `read` a range and an outline. Its two ends alone would hide a file's middle with no way to reach it. New sessions run `["slice", "preview", "cap"]`.
- The outputs folder is not read-only to `shell`: a command can write anywhere the developer's permission rules allow, as before.

- [x] A 100,000-character failed build: the model sees the error from the tail, and the path.
- [x] The model searches the path with `grep` without a prompt; a `write` to it is refused.
- [x] Replay: `preview` against `cap` on the fixture is within 5% of the same tokens (both ends shown for the price of one), and the failing build's error reaches the model, which the cap cut off.
