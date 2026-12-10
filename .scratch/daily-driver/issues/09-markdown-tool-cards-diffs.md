# 09: Markdown, tool cards and diffs

**What to build:** The conversation becomes readable:
- **Replies** are rendered as markdown, with HTML disabled, and code blocks are syntax-highlighted.
- **Tool calls** are collapsible cards:
  - `edit` and `write` show the file and a line diff;
  - `shell` shows the command, exit code and output;
  - `read`, `grep`, `find` and `ls` show what they looked at.

  The full output is a click away.
- **Permission prompts** show a diff for `edit`/`write`, and offer "always allow" (ticket 04's route).

**Blocked by:** 07

**Status:** todo

**Covers stories:** 20 (app), 36–38

- [ ] Markdown in a reply can never inject HTML or script. Test it with a reply containing `<script>` and an `onerror` image.
- [ ] The highlighter loads only the languages that appear in a reply.
- [ ] `write` on a new file shows all lines as added. `write` over an existing file diffs against what was there before the call. The core includes that old content in the event when it is under the tool output cap.
- [ ] Unknown tools (from milestone five) get a generic card with their arguments as formatted JSON.
- [ ] Playwright tests:
  - markdown and code rendering;
  - an edit card's diff;
  - a shell card;
  - a permission prompt's diff and "always allow" making a rule.
