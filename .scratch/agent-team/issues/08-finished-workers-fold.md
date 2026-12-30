# 08: Finished workers fold away

GitHub: #274

**What to build:** under a session, the sidebar shows running workers by name and all finished ones as a single line.

**Blocked by:** none

**Covers stories:** 11

**Status:** ready-for-agent

- [ ] Running workers, and those waiting for an answer, are always listed under their session.
- [ ] Finished ones are one line, such as "3 finished". It opens to list them and remembers being opened.
- [ ] A finished worker with changes still to accept is counted on that line: "3 finished, 2 to review".
- [ ] A worker opened by the developer, or found by the filter, is shown while it is.
- [ ] Moving from running to finished doesn't make the list jump under the pointer or lose the keyboard focus.
- [ ] Checked with 40 finished and 4 running workers under one session.

- [ ] The count comes from the session list, without running Git for each row. A worker's report records how many files it changed, and accepts and discards are read from the chief. Workers from before this release are counted as finished only.

**Notes:** today `workersWords` folds running and finished ones together.
