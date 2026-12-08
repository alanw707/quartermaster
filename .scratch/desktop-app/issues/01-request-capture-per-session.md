# 01: Request capture per session

**What to build:** Two sessions can run at once in one process, on the same provider, and each session's record holds only its own requests, failed attempts, retries and response usage. Today each session wraps the process-wide `fetch` for its provider's base address, so a second session on the same provider would record the first one's requests too. The capture, retry and response-scan wrappers become installed once and route each request to the session whose turn sent it, through an async context set around the turn. This is a prefactor for `qm serve`; the command line behaves exactly as before.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Covers stories:** 20, 21

- [ ] Two sessions started in one process against the same fake provider, with turns that overlap in time, each write a record whose requests all verify and include none of the other session's requests.
- [ ] Failed attempts and retries are recorded in the session that made them, and a credential renewal in one session does not appear in the other.
- [ ] Usage read from responses (the response scan) is reported to the session that made the request.
- [ ] Requests made outside any session's turn (model listings, logins, token renewal before a session starts) are not captured, as today.
- [ ] Every existing test passes unchanged.
- [ ] The test drives two in-process sessions through the runner's public interface against the fake provider (the CLI cannot run two sessions in one process yet); ticket 04 proves the same thing again through `qm serve`.
