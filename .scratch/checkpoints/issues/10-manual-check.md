# 10: Manual check against real providers

**What to build:**

- One real session per provider changes files by edit and by shell, and is restored from the Changes tab.
- A second session runs in a worktree.
- A commit made mid-session reaches the model as HEAD moved.
- Note each friction in the roadmap.

**Blocked by:** 01–09

**Covers stories:** all

**Status** — Partial. Real Codex edit, shell, moved HEAD and Restore exercised. On 9223807 the packaged app restored exact bytes after restart for all three simulated providers. A separate keyboard test preserved a developer commit, an existing file exposed by an ignore change and a file with uncertain original line endings. The other real providers remain open.
