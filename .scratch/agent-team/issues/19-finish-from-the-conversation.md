# 19: Accept, correct or stop from the conversation

GitHub: #294

**Release:** 0.6.0, [the command center](../command-center.md)

**What to build:** finish a job without leaving the conversation.

**Blocked by:** 17, 18

**Covers stories:** 8, 9

**Status:** implemented. Existing review controls and checkpoint restore are available from the job dialog. Live steering and new correction jobs are covered in test/lead.test.ts.

- [x] A job with changes ends with a short message and Accept, Look first and Discard. Accept and Discard do what the Workers view does today, with the same checks and conflict handling.
- [x] Nothing reaches your folder without your yes.
- [x] Finished changes that wait are counted in the sentence, but don't hold up other questions.
- [x] Two jobs that changed the same lines say so before you accept either.
- [x] After accepting, the checks run on the result, and a failure is told in the conversation. `test/ui-combined.test.ts` confirms the lead records a failing check after acceptance and the conversation names it.
- [x] **Undo** puts the files back through the existing restore, and says so when later edits prevent it.
- [x] Writing to a job that is running reaches that job. **Stop** stops only it, and says what happened to its changes.
- [x] A correction to a finished job starts a new one with the first one's report. Sending the same agent back is ticket 05.
