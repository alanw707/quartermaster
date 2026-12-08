# 13: Manual check against the real services

**What to build:** A person runs a short scripted session against the real Copilot service and the real Anthropic API to close the milestone. It is not automated because it spends real credits. It answers the open facts the spec lists.

**Blocked by:** 05, 06, 08, 10, 11, 12

**Status:** ready-for-human

**Covers stories:** none directly; it confirms the milestone as a whole

- [ ] A written checklist exists for the run: log in, list models, a session with a read, an edit and a command, an interruption, then reprint and verify a request.
- [ ] The checklist passes against Copilot and against the Anthropic API, using the compiled executable.
- [ ] Recorded answer: does Copilot's response include token usage, and cached-token counts? If not, the Copilot readout is confirmed as marked "counted locally".
- [ ] The cost `qm` reports for the run is compared with what each provider's own usage page shows, and the difference is written down.
- [ ] A second turn on each provider shows cached-read tokens above zero.
- [ ] Findings are appended under a `## Comments` heading in this file, and the spec's "Further Notes" is updated with the settled facts.
