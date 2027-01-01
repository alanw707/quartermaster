# 21: Spoken replies

GitHub: #296

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** turn on a voice and hear what matters without looking.

**Blocked by:** 13

**Covers stories:** 4

**Status:** implemented. `test/center-render.test.ts` substitutes a local and a remote voice and checks the actual utterance selected. Native voice quality remains a manual check.

- [x] Off by default. One switch on the screen, remembered.
- [x] Uses a voice that runs on the computer itself. Voices that send text elsewhere are left out.
- [x] Speaks outcomes, questions and failures. Never code, commands, paths or long replies.
- [x] Stops when you type, press Escape or turn it off.
- [x] The core ripples while it speaks. Everything spoken is also on the screen.

**Notes:** The one to drop if 0.6.0 needs to be smaller.
