# 01: Carry-over fixes from milestone one

**What to build:** Three small output faults found in milestone one's real run (ticket 13 of the core-cli spec) are fixed on the command line, and in the app wherever it shows the same words (`cliText`).

**Blocked by:** None (can start immediately)

**Status:** not started

**Covers stories:** 36, 37, 38

- [ ] A turn whose request the provider rejected prints and records no cost (no `0.000000 (copilot, credits)`), shows that it has no usage, and is not counted as a priced session in `qm sessions`, `qm cost` or the app's session list.
- [ ] A rejection line does not end with `..` when the provider's message already ends with a full stop.
- [ ] The Ctrl+C hint at the empty prompt prints once. Find out first whether the second print came from a second press or from the hint being re-printed, and write the cause in Comments.
- [ ] Tests through the existing seam (the fake providers behind `qm run`) for each fix. The other command-line output tests stay green unchanged.
