# 02: Replay

**What to build:** spec section 3. `replay(events, store, rules)` in `src/context/replay.ts` and `qm replay <session> [--off <rule>] [--only <rule>]`. A fixture writer under `test/fixtures/records/` that records a session with large outputs, a failed build and a long run of reads against the fake provider.

**Blocked by:** 01

**Status:** done

- [x] Replaying the fixture with its recorded rules gives the recorded requests' messages, and every request rebuilds byte for byte.
- [x] `--off cap` reports more tokens than the recorded run: the characters cut, less the cut notices, / 4.
- [x] A record from before ticket 01 replays, says it has no stored outputs, and measures nothing it cannot.
