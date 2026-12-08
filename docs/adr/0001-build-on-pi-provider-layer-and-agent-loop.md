# Build on Pi's provider layer and agent loop, with our own core above

Quartermaster uses Pi's lower-level packages (provider access and the agent loop) as libraries, and owns everything above them: tools, the session record, cost, the extension API and the UI. Provider auth, streaming and per-model quirks are tedious and not what makes this harness different, while the session record is, so it must not be someone else's file format.

## Considered Options

- **Write everything from scratch.** Rejected: months of provider work with no gain in control.
- **Use Pi's full coding agent and add features as Pi extensions.** Rejected: the session format and extension model would be Pi's, and running arbitrary Pi extensions conflicts with the extension lockdown (ADR-0006 covers tools; the lockdown covers where code may load from).
- **Build on DeepSeek's `dsh`.** Rejected: developer preview with breaking changes promised, Node-only, and built around compaction. Its event-log design is borrowed (ADR-0003).

## Consequences

Pi extensions do not run in Quartermaster. Pi's release cadence and runtime requirements become ours for the layers we depend on; whether those packages run cleanly on Bun on Windows is unverified until the first milestone.
