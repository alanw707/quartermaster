# 17: One question at a time

GitHub: #292

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** everything that waits for you comes through the conversation, in order, and nothing else interrupts.

**Blocked by:** 13, 15

**Covers stories:** 4

**Status:** in progress. Permission and budget prompts, workflow gates and dialogs reuse the active session controls. The center can answer a waiting permission from another conversation in the project without switching the draft. See test/ui-command-center.test.ts. Two simultaneous requests can be prioritized without changing the active draft. Confirmed decisions name their task. Selecting Edit request on a provider error restores text for review without sending it.

- [ ] One queue for the lead's questions, a job's questions, permission prompts and budget prompts, from every job of this project.
- [x] One is open at a time, last in the conversation. New messages go above it. It leaves when it is answered or its job ends.
- [ ] Each says which job it is about, offers clear choices with what follows from each, and takes a written answer as well.
- [ ] The sentence counts all that wait, including in other projects, and leads to them. Opening a waiting job brings its question forward.
- [ ] Your answer shows which job it was about.
- [ ] An answer given elsewhere, in the session or on another screen, closes it here too. Two answers can't both count.
- [x] A permission prompt shows the real command in full. It is never shortened or reworded.
- [ ] Typing something else while a question is open is allowed. Your draft stays, and the question comes back after the reply.
- [ ] A failed job says what was tried, and gives choices.

**Notes:** Permission prompts are rare, since sessions run without asking by default (ADR-0032), but must never be missed.
