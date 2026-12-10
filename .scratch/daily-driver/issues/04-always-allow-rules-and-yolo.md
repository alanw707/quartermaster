# 04: Always-allow rules and yolo

**What to build:**

- **Always allow.** A permission prompt gains "always allow". The rule it makes is saved in the session folder's `.quartermaster/permissions.json`. Rules from `~/.quartermaster/permissions.json` apply everywhere.
  - A rule is `{ tool }`, or `{ tool: "shell", prefix }`. A prefix matches at a word boundary, so `bun test` matches `bun test x` but not `bun testing`.
- **Yolo.** A new permission level, `yolo`, allows everything. It is chosen per session and shown.
- **Recording.** Every decision is recorded with how it was made.

**Blocked by:** 01

**Status:** todo

**Covers stories:** 20–23

- [ ] `qm run` offers `[y]es · [n]o · [a]lways` at a prompt. For a shell call, "always" asks for the prefix, proposing the command's first word or two.
- [ ] `qm serve`: the permission answer route accepts `always` with an optional prefix. The page gets the option in ticket 09/12. Until then, it is tested over HTTP.
- [ ] `permission_decision` carries `how`: `asked`, `rule` (with the rule and its file), `yolo` or `read_only`.
- [ ] `--permissions yolo` and the start-session route accept `yolo`. The level is in `session_start`, and `qm run` prints a warning line at start.
- [ ] A command chained with `;`, `&&`, `|` or a newline matches a rule only if **every** part matches a rule. Otherwise it asks.
- [ ] Tests:
  - a rule made from a prompt, then the same call not asking;
  - prefix boundaries;
  - a chained command still asking;
  - user and project rule files;
  - yolo never asking and being recorded;
  - `how` on every decision.
