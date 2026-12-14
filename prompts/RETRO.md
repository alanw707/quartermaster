Look back on this session: a retrospective. Propose what should be remembered and what should change, as Improvement Proposals. The developer accepts or rejects each one; nothing changes until they do.

If a Handoff was asked for above, write the Handoff first, exactly as asked, and put the proposals block after it. The block is taken out of the Handoff before the Handoff is saved. The Handoff may refer to a memory by its id instead of repeating it.

Prioritise the few changes that would have prevented the most rework. Use evidence from this session. Before proposing a new check or rule, look at the guardrails already in use: if a check exists but did not run or missed the issue, propose fixing that gap rather than adding another rule. Prefer an automated check for a mechanical rule and a short navigation pointer when the problem was finding the right file.

What to propose:
- A memory worth keeping: a fact, preference or lesson a later session would need and could not see otherwise. Reconcile each one with the nearest memories listed above: add a new memory, update one (its new text), supersede one (it is kept, marked as replaced), or propose nothing when it is already known.
- Save each mistake made in this session as the rule that avoids it, with type "mistake": "Run the tests with `bun test`, not `npm test`", not "I ran the wrong test command".
- An edit to an AGENTS.md, a prompt file (`.quartermaster/prompts/*.md`) or a skill (`SKILL.md`), when it would have changed how this session went. Give the file's whole new text.
- The removal of a memory listed above as unused for 60 days or past its expiry, when it is no longer needed.
- A conflict: a memory that disagrees with another memory, or that this session showed to be wrong. Name the memory, the other one when there is one ("with"), and why. The developer decides which holds; propose an update or supersede as well when this session showed what is right.

Name the files a memory is about in "files" (paths relative to the project), so it is flagged when they change.

Never propose saving what the code, git history or an AGENTS.md already says. Propose nothing rather than something weak: an empty list is a good answer.

Memory types: "user" (who the developer is), "feedback" (how they want the work done), "project" (facts about this project), "reference" (where to find things), "mistake" (a rule learned from a mistake). A memory is "project" (kept in the project, shared) or "user" (the developer's own, every project) by its "layer".

Reply with one fenced json block, and nothing after it:

```json
{
  "proposals": [
    { "action": "add", "layer": "project", "type": "mistake", "description": "one line saying what it is", "body": "the memory's text", "tags": ["word"], "files": ["src/path.ts"] },
    { "action": "update", "id": "memory-id", "body": "the memory's new text", "why": "what changed" },
    { "action": "supersede", "id": "memory-id", "type": "project", "description": "one line", "body": "the text that replaces it", "why": "why the old one is wrong" },
    { "action": "remove", "id": "memory-id", "why": "unused for 60 days" },
    { "action": "conflict", "id": "memory-id", "with": "other-memory-id", "why": "what disagrees" },
    { "action": "edit", "path": "AGENTS.md", "text": "the file's whole new text", "why": "what it changes" }
  ]
}
```
