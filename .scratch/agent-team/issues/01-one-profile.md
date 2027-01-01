# 01: One profile, start to finish

GitHub: #267

**What to build:** a developer writes `.quartermaster/agents/<name>.md`, the chief gives a job to that agent, and the worker runs with its instructions.

**Blocked by:** none

**Covers stories:** 1, 3, 4, 5

**Status:** done, on `feat/agent-profiles`. Tool enforcement is ticket 02.

- [ ] Profiles are found in the project, the user's folder, extensions and the built-ins; the first place that has a name wins.
- [ ] `extends` takes settings and instructions from another agent, chains, and can extend the agent it replaces.
- [ ] `extends` looks only in the file's own place and those below it. Tested with a project that replaces an agent the user's own one is built on.
- [ ] A loop, missing base, unknown setting or wrong value leaves that agent out, with a notice naming the file. The session starts.
- [ ] `api.registerAgent(...)` adds one from an extension, checked in the same way.
- [ ] A job may name an `agent`. An unknown name refuses the whole call and lists the names there are. (Requiring it moved to ticket 02: with only `explorer`, it would have stopped every writing job.)
- [ ] A job without `access` gets its profile's. It can ask for less. Asking for more is refused before any worker starts.
- [ ] The chief's list has a few words for each agent, marks a replaced built-in, and `delegate.md` has the choosing rules.
- [ ] The worker's system prompt has the profile's instructions in the persona's place, or after a custom `SYSTEM.md`, which has no persona. Its `skills` are included.
- [ ] A project profile can include only skills on the user's always-on list. `.quartermaster/agents` is a protected project path.
- [ ] The profile's effort applies. Its time and token limits apply unless the job gives its own.
- [ ] The profile is resolved from the chief's folder when the chief starts. Tested with an uncommitted project profile and a writing job, and with a profile edited or removed mid-session.
- [ ] `session_start.agent` records name, source, hash and the resolved tools. A project's profile is among the session's project files.
- [ ] A continued worker, an older chief and a saved plan without `agent` behave as before.
- [ ] Tool definitions stay within the budget set in the spec, also with 50 custom agents with long names.

**Notes:** ships with one built-in, `explorer`, so there is something to run. The other nine are ticket 02, and plans are ticket 06. `model` in a profile works here; `strength` is read and checked but used from ticket 03.
