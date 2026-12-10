# 04: Always-allow rules and yolo

**What to build:**

- **Always allow.** A permission prompt gains "always allow". The rule it makes is saved in the session folder's `.quartermaster/permissions.json`. Rules from `~/.quartermaster/permissions.json` apply everywhere.
  - A rule is `{ tool }`, or `{ tool: "shell", prefix }`. A prefix matches at a word boundary, so `bun test` matches `bun test x` but not `bun testing`.
- **Yolo.** A new permission level, `yolo`, allows everything. It is chosen per session and shown.
- **Recording.** Every decision is recorded with how it was made.

**Blocked by:** 01

**Status:** done

**Covers stories:** 20–23

- [x] `qm run` offers `[y]es · [n]o · [a]lways` at a prompt. For a shell call, "always" asks for the prefix, proposing the command's first word or two.
- [x] `qm serve`: the permission answer route accepts `always` with an optional prefix. The page gets the option in ticket 09/12. Until then, it is tested over HTTP.
- [x] `permission_decision` carries `how`: `asked`, `rule` (with the rule and its file), `yolo` or `read_only`.
- [x] `--permissions yolo` and the start-session route accept `yolo`. The level is in `session_start`, and `qm run` prints a warning line at start.
- [x] A command chained with `;`, `&&`, `|` or a newline matches a rule only if **every** part matches a rule. Otherwise it asks.
- [x] Tests:
  - a rule made from a prompt, then the same call not asking;
  - prefix boundaries;
  - a chained command still asking;
  - user and project rule files;
  - yolo never asking and being recorded;
  - `how` on every decision.

## Comments

**What was built.**

- `src/permission-rules.ts` (new): the rule files, matching, and the session's rule book.
- `src/permissions.ts`: the `yolo` level, `how` on every decision, and the "always" answer.
- `qm run`:
  - the prompt reads `Allow? [y]es · [n]o · [a]lways`;
  - "always" on a shell call asks `Always allow commands starting with (Enter for "<proposal>"):`;
  - `a <prefix>` / `always <prefix>` on one line skips that question;
  - the saved rule is confirmed in a line: `(always allowed from now on: ..., saved in <file>)`;
  - `--permissions yolo` (or `"permissionLevel": "yolo"` in config.json) prints `qm: warning: permission level yolo: every write, edit and command runs without asking.` with the session header, from-Handoff sessions included.
- `qm serve`: the answer route takes `always` and an optional `prefix`; the start-session route takes `yolo` (it checks against `PERMISSION_LEVELS`).
- `session_start.projectFiles` lists `.quartermaster/permissions.json` when the folder has it at start.
- Tests: `test/permission-rules.test.ts`, 12 tests over `qm run`, `qm serve` and the exported matching functions. Existing tests changed only where the prompt's words changed, where `how` is now in an exact comparison, and where a `read` call now has a `permission` event.

**The rules API (ticket 12's Settings screen).** All in `src/permission-rules.ts`:

- Types:
  - `PermissionRule = { tool: string; prefix?: string }`;
  - `SourcedRule = { rule, source: "user" | "project", file }`.
- Files:
  - `userRulesPath()`: `<QM_HOME>/permissions.json`;
  - `projectRulesPath(cwd)`: `<cwd>/.quartermaster/permissions.json`;
  - `PROJECT_RULES_FILE`: `.quartermaster/permissions.json`, as `projectFiles` lists it.
- `loadRules(cwd?) → { rules: SourcedRule[], files: { user, project? }, projectFiles }`. It reads afresh on each call, the user's rules first. Without `cwd` it reads the user's only.
- `readRuleFile(file) → PermissionRule[]`: `[]` when the file is missing.
- `addRule(file, rule) → PermissionRule`:
  - makes the file and its folder, and does not add a duplicate;
  - keeps other top-level keys;
  - returns the rule as saved, with the prefix's whitespace collapsed.
- `removeRule(file, rule) → boolean`: removes every copy, and says whether there was one.
- `ruleProblem(rule) → string | undefined`: why a rule cannot be saved. Use it to check input.
- Matching:
  - `matchRules(rules, toolName, args) → SourcedRule[] | undefined`: the rules that let a call through (one per rule used by a chained command), or undefined when the call must be asked about;
  - `commandParts(command)`;
  - `prefixMatches(prefix, part)`;
  - `proposePrefix(command)`;
  - `ruleBook(cwd)`: the `RuleBook` a session uses.
- Errors:
  - a file that cannot be used throws `ConfigError` (from settings.ts), so serve routes answer 400 `{ error, file }` as for config.json;
  - the message is `the config file <path> is not valid JSON at ...` or `... has a rule (number N) that ...`.
- File format: `{ "rules": [ { "tool": "write" }, { "tool": "shell", "prefix": "bun test" } ] }`.

**The permission-answer route (ticket 09's prompt).**

- Request: `POST /api/sessions/:id/permissions/:toolCallId` with `{ answer: "allow" | "deny" | "always", prefix?: string }`.
- Success: `200 { toolCallId, answer, prefix? }`.
- "always" allows the call and saves a rule in the session folder's `.quartermaster/permissions.json`:
  - a shell call gets `{ tool: "shell", prefix }`; without `prefix`, the core uses `proposePrefix(command)`, as `qm run` proposes;
  - any other tool gets `{ tool }`.
- 400 for:
  - a `prefix` with `allow` or `deny`;
  - a `prefix` for a waiting prompt that is not a shell call;
  - a prefix that chains commands or holds `( ) < > \`` or `$(`. The error text comes from `ruleProblem`.
- 404 and 409 as before.
- The rule saved is in the stream's `permission_decided.saved`, `{ tool, prefix?, source, file }`, and in the record's `permission` event.
- A propose-prefix call for the page to prefill the box can be a route in ticket 09/12; `proposePrefix` is exported.

**The decision's shape.**

- The record's `permission` event and the stream's `permission_decided` carry:
  - `decision`;
  - `by` (`user`, `level`, `rule`, `read_only`, `end_of_input`, `interrupt`);
  - `how` (`asked`, `rule`, `yolo`, `level`, `read_only`);
  - with `how: "rule"`, `rules: [{ tool, prefix?, source, file }]`;
  - after an "always", `saved: { tool, prefix?, source, file }`, or `notSaved: <why>` when the file could not be written (the call still runs).
- The exchange's `permission` item carries `how`, `rules` and `saved` when present.

**Decisions.**

- **Event names kept.** The spec calls it `permission_decision`. The record's event stays `permission` and the stream's `permission_decided`, so old records, the inspector and the page keep working. `how` is added to both, and `by` is kept.
- **`how: "level"` added.** The four values in the ticket leave out the allow-edits level letting a write or edit through. That is `how: "level"`; `yolo` is its own value.
- **Read-only tools now get a decision.** "Every decision is recorded", and `read_only` is one of the values. So a `read` call now has a `permission` event (`by` and `how` both `read_only`), and `permission_decided` is streamed for it. Ticket 03's grep/find/ls should join `NO_PERMISSION_NEEDED` (or whatever replaces it) and will get the same. The current page shows such a decision as one meta line (`read: allowed (by read_only)`); ticket 09's tool cards can fold it away.
- **Order of the check.**
  1. read-only;
  2. yolo;
  3. allow-edits for write and edit;
  4. rules;
  5. ask.

  A `{ tool: "shell" }` rule with no prefix allows every command. "Always" on a shell call always makes a prefix rule.
- **Matching is strict.** A shell command is split on `;`, `&&`, `||`, `|`, `&` and line breaks, and every part must match a prefix rule.
  - A command holding any of these never matches a prefix rule, and is asked about:
    - a backtick (PowerShell's escape and line continuation, bash's substitution);
    - `$(`, `${`, `(` or `)`, since PowerShell runs a parenthesised argument as a command;
    - `<` or `>` (a redirection can overwrite a file).
  - `2>&1` alone is left out before checking, so `bun test 2>&1` still matches.
  - Separators inside quotes split too. That only makes more parts that each must match, so it asks more, never less.
  - A prefix matches at a space boundary only, case-sensitively, with runs of whitespace collapsed:
    - `bun test` matches `bun test` and `bun test x`;
    - it does not match `bun testing`, `bun test/x` or `Bun test`.
- **Proposal.** The command's first word, plus the second when it is a plain word: not an option, and not a path with `/`, `\` or `.`. So:
  - `bun test src/x.ts` gives `bun test`;
  - `git status` gives `git status`;
  - `ls -la` gives `ls`.

  Enter takes the proposal. A bad prefix is explained, and the question is asked again.
- **Rules are read at every call, not fixed at start.**
  - A rule made mid-session applies to the next call.
  - A rule removed in Settings stops applying at once.
  - At start the files are validated: a broken file stops the session before anything is recorded, as a broken config.json does.
  - A file broken mid-session lets nothing through by rule: the call is asked about.
  - `projectFiles` lists `permissions.json` only if it existed at start. A rule made during a session is recorded in that decision's `saved`.
- **"Always" saves to the project file**, even for a session in the folder that holds the Quartermaster home. There, the project file is the user's, read once, as in ticket 01.
- **Yolo** is a permission level like the others, so the Handoff settings prompt, config.json and the start routes accept it. A session started from a yolo session's Handoff, auto-continue included, is yolo too and prints the warning. It is "shown" through `session_start.permissionLevel`, `liveEntry.permissionLevel` and the warning line. The page's header shows it in ticket 08.
