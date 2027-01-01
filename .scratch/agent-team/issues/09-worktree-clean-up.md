# 09: Safe worktree clean-up

GitHub: #275

**Release:** 0.7.0

**What to build:** a worker's worktree goes away by itself once nothing in it would be lost.

**Blocked by:** 04, 05

**Covers stories:** 13

**Status:** ready-for-agent

A worktree and its branch are removed only when **all** of these are true:

- [ ] Its worker has ended, and no session, reviewer or command is using the folder.
- [ ] It has no changes, or they were accepted in full, that accept hasn't been undone, and either the accepted files are in a commit on the chief's branch or 7 days have passed.
- [ ] What is on disk is still exactly what was accepted. Later edits keep it. This uses the revision recorded at accept. For older accepts, every file must have been applied and still match; otherwise it stays.
- [ ] The worktree's HEAD and branch are at the start commit, or at the one recorded at accept.
- [ ] It has no ignored file outside a short list of folders that can be rebuilt, such as `node_modules`, other than what `worktrees.setup` made. This covers a database or `.env` made by a command or put there by hand, which Git's diff doesn't show.
- [ ] Quartermaster made it, going by the chief's and worker's records, not by the folder's name.

And:

- [ ] A conflict, a skipped file such as a binary one, a change to a file's mode only, or anything that can't be read keeps the worktree.
- [ ] Each rule above has a test where only that rule fails and the worktree stays.
- [ ] Links inside are unlinked, never followed. This is done in `removeWorktree`, so Discard and Remove get it too. On Windows a removal can otherwise delete a linked `node_modules`.
- [ ] A folder in use is left and tried again later, without an error message.
- [ ] The chief's record gets an event saying what was removed and why. The Workers view says "Accepted, worktree removed".
- [ ] Leftovers from before this release are checked by the same rules when the app starts, without slowing the start.
- [ ] `workers.cleanWorktrees` turns it off. A project can't change it.
