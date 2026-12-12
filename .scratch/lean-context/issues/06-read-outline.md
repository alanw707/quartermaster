# 06: A large read with no range returns an outline

**What to build:** spec section 8. `read` gains `offset?` and `limit?`; a large file read with no range returns an outline. New sessions only.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A 5,000-line TypeScript file read with no range: the outline lists its exported functions and classes with line numbers.
- [ ] `offset` and `limit` return exactly those lines, numbered.
- [ ] The rule `cap` leaves new sessions' rules: a large read is the outline, and a ranged read over the cap is shortened by `preview` (which stops skipping `read`).
- [ ] `details.fileSha256` (milestone eight's, the whole file's hash) is unchanged by a range.
- [ ] Replay: the saving on the fixture's large reads, recorded in the PR.
