# 02: Replay

**What to build:** spec section 3. `replay(events, store, rules)` in `src/context/replay.ts` and `qm replay <session> [--off <rule>] [--only <rule>]`. A fixture writer under `test/fixtures/records/` that records a session with large outputs, a failed build and a long run of reads against the fake provider.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Replaying the fixture with its recorded rules gives the recorded requests' messages, and every request rebuilds byte for byte.
- [ ] `--off cap` reports more tokens than the recorded run, by the cut characters / 4.
- [ ] A record from before ticket 01 replays, says it has no stored outputs, and measures nothing it cannot.
