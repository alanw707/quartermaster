# 08: A calmer left panel

GitHub: #274

**What to build:** the left panel answers one question, where do I go next? Everything else moves to where it is used, and workers leave the panel.

**Blocked by:** none

**Covers stories:** 11

**Status:** released in 0.5.63 (`b2f95d3` on `main`). Before closing the issue, check the boxes below against `main`; whatever is missing gets a small ticket of its own.

**Top**
- [ ] Search and New session are two icons beside the name, with labels for screen readers, and tooltips that show any shortcut. The collapse control stays.
- [ ] The Workflows button goes. **Run** in the message box opens the same thing.
- [ ] The "Needs you" button becomes an amber count beside each project, also when that project is folded.
- [ ] The version is in Settings.

**Projects and sessions**
- [ ] Pinned sessions come first, only when there are some.
- [ ] An open project shows its three latest sessions, then "3 more". A pinned, current, working or waiting session is never behind "more".
- [ ] Projects remember being open or folded. In this release, clicking one opens or folds it.
- [ ] No tree lines, and no dot on an idle session. A working one has a dot.
- [ ] The time shows on hover and keyboard focus, and always on touch screens.
- [ ] Pin, rename and delete are in one menu per session, reachable by keyboard and touch. Renaming and removing a project work the same way.

**Workers**
- [ ] Workers aren't listed in the panel. They are in the Workers view of the session that started them, where each can still be opened.
- [ ] That view lists running workers first and folds finished ones into one line, such as "3 finished, 2 to review".
- [ ] A session is marked amber when it, or a worker inside it, waits for an answer or has failed. Opening it leads to that worker.
- [ ] Search still finds a worker by its job.
- [ ] Deleting a session still offers to include its workers.

**All of it**
- [ ] Rows don't move under the pointer, and keyboard focus isn't lost when something starts or finishes.
- [ ] The marks and counts come from the session list, without running Git for each row and without a model request. A worker's report records how many files it changed, and accepts and discards are read from the chief. Workers from before this release count as finished only.
- [ ] Checked with 60 sessions in 6 projects, long names, and 40 finished and 4 running workers under one session, in every design, light and dark, by keyboard and at 320 px.

**Notes:** the mockup is `.scratch/agent-team/home-mockup.html`; **Today's panel** switches to the current one. Home and Bots in it belong to 0.9.0. The mockup doesn't show pinned sessions, the row menu or a session's amber mark.
