# Recovering a session that was not ended, and deleting one

Two things a daily driver needs and the record made awkward: going on after qm crashed, and removing a session. Both are done without rewriting any record (ADR-0003).

## Recovery

A record with no `session_end` used to be refused by Continue, because nothing told a crashed session from one another qm was still running.

**Decisions:**
- **A running mark tells them apart.** A session writes `<id>.running` (the process id and when that process started) beside its record when it starts or is continued, and removes it at `session_end` (`src/running-mark.ts`). The mark is not part of the record: it says who holds the file, nothing about what was sent.
  - Mark present and its process alive: running. Continue is refused, as before.
  - Mark present and its process gone, or no mark at all (a record from before the mark): nobody holds it. Continue recovers it.
- **Recovery is a continue.** `session_resumed` carries `recovered: { unanswered }`. The same model, prompt, tools and folder apply, and the same claim stops two recoveries at once.
- **A cut-off tool call gets a recorded result.** Each call of the last reply that has no `tool_result` gets one, appended before `session_resumed`, with `recovered: true` and an error text saying qm stopped before the call returned and its outcome is unknown. Only a turn with no `turn_usage` can have such calls, and a reply that failed or was interrupted is skipped: it is never sent again, so a result for its call would reach the provider with no call to answer. The next request then rebuilds from the record like any other, and the model is told not to trust that the call's work was done.
- **The list says which it is.** An interrupted session nobody holds has `recoverable: true`; the app shows "interrupted, can be continued" and offers Continue.

**Rejected:**
- **Letting Pi answer orphaned calls when it builds the request.** The request would hold text no record event carries, so it would not rebuild.
- **A lock held open by the process.** Bun gives no file lock on Windows that outlives nothing and dies with the process; a pid in a file is checked in one line.
- **Writing `session_end` for the crashed session at recovery.** The record would claim an end that never happened.

**Consequences:**
- A process id is reused, after a reboot above all, so the mark also holds when its process started. A live process with the mark's id that started at another time (more than ten seconds apart) is another program and holds nothing. The start time is read on Windows only (elsewhere it moves when the clock is set, which would make a running qm look like another program). When it cannot be read, or the mark has none (0.4.0 and 0.4.1), the id alone decides and a reused one reads as "still running"; the developer can delete the `.running` file.
- A session still run by a qm older than the mark has no mark, so a newer qm would recover it while it runs. Close old versions before continuing their sessions.
- The turn that was cut off gets its `turn_usage` at recovery, marked `recovered: true` and appended before `session_resumed`. Its figures come from the turn's recorded messages. A request whose reply was never recorded is not counted, so the figure can be low by one request.
- A record whose last line is torn is still refused as damaged.
- What a cut-off command started may still be running; qm cannot know.

## Deleting

**Decisions:**
- **Delete moves the record to `<home>/trash/sessions/`.** Nothing is destroyed; emptying that folder removes it for good. The session's claim and mark files are removed.
- **A running session is refused**, whether this qm runs it or another process holds its mark. An interrupted session nobody holds can be deleted.
- **A member of a Session Chain can be deleted.** The rest of the chain still lists and costs; the missing member is said to be missing.

**Rejected:**
- **Deleting for good at once.** A record is the only copy of what was sent and what it cost.
- **A "deleted" event in the record.** A record that stays in the list's folder would have to be hidden everywhere it is read.
