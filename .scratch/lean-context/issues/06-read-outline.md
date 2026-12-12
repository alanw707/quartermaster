# 06: A large read with no range returns an outline

**What to build:** spec section 8. `read` gains `offset?` and `limit?`; a large file read with no range returns an outline. New sessions only.

**Blocked by:** 01

**Status:** done

- [x] A 5,000-line TypeScript file read with no range: the outline lists its exported functions and classes with line numbers.
- [x] `offset` and `limit` return exactly those lines, numbered.
- [x] The rule `cap` leaves new sessions' rules: a large read is the outline, and a ranged read over the cap is shortened by `preview` (which stops skipping `read`).
- [ ] `details.fileSha256` (milestone eight's, the whole file's hash) is unchanged by a range.
- [x] The saving, measured with the rules on real files at the default cap: `src/runner.ts` (74,457 characters) was 30,092 characters under the cap and is a 3,395-character outline; `ui/state/sessions.ts` 30,090 to 2,878. The fixture's cap of 2,000 is too small to show it.

**Notes:**

- The outline is a preview rule, `outline`, not part of the tool: `read` with no range still returns the whole file, which goes to the Output Store, and the rule chooses what the model sees. So a continued session, whose recorded rules have no `outline` and whose recorded `read` takes no range, behaves as it did.
- `preview` still skips a whole-file read, for those sessions; it now shortens a ranged read over the cap.
- A file with no declaration lines (a log, data) is shown by its start and its end.
- The outline also lists methods one level in (`name(...) {`), which have no keyword in TypeScript.
- `details.fileSha256` is milestone eight's field and is not on this branch. A ranged read hashes nothing here; whoever merges second checks the hash is of the whole file.
