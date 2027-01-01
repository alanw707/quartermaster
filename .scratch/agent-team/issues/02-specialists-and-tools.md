# 02: The ten specialists, held to their tools and skills

GitHub: #268

**Release:** 0.6.0

**What to build:** the built-in agents in the spec's table, each limited to its tools and skills by Quartermaster and not just by its instructions. All of them optional.

**Blocked by:** 01

**Covers stories:** 1, 2, 14, 15

**Status:** implemented in agents/ and src/agents/. See test/agent-tools.test.ts and test/specialist-session.test.ts. The built-ins share the existing agent directory instead of creating a second registry under prompts/.

- [ ] The ten built-ins are files in `prompts/agents/`, written to the same rules as a developer's own.
- [ ] `agent` stays optional. A job without one runs exactly as a worker does today, tested on the request it sends.
- [ ] Each built-in starts with the tools in the spec's second table and `skills: none`.
- [ ] Each built-in says when to use it and when another fits better, along the lines in the spec.
- [ ] The three reviewers extend one shared base. The base can be extended but isn't offered to the chief.
- [ ] A tool outside `tools` is not sent and can't be reached through `tool_search` or `use_tool`, for built-in, code, browser, web, extension and MCP tools alike.
- [ ] A continued worker, and tools an extension lists later, are held to the same list.
- [ ] `shell` brings `job`. `read`, `write` and `edit` limit the `file` tool. Tested with each tool interface.
- [ ] `tools` and `skills` take plain names, or `+name` and `-name` on what `extends` gives, and `all`. `skills` also takes `none`. Mixing plain names with `+` or `-` is a problem that names the file.
- [ ] A real tool that this folder or provider lacks is skipped without a notice.
- [ ] A name in `tools` that doesn't exist is a notice, not a failure: another computer may lack an extension. When an extension lists tools later, the notice waits until it has.
- [ ] `researcher` can search the web in a read-only job on Codex and Anthropic. Its writes are still refused. Under `ask` the search asks through the chief; under `yolo` it doesn't.
- [ ] A read-only worker whose profile doesn't name `web_search` still doesn't get it.
- [ ] The researcher's report reaches the chief labelled as untrusted. It is told never to put file contents or secrets in a query. Tested with a page that contains an instruction.
- [ ] `skills` limits which skills the worker's prompt lists and which skill folders its file tools may open. Left out, it is as today. Skills turned off stay off; always-on ones are included unless the profile drops them.
- [ ] `loadSkills` includes instructions from the start, as `skills` did in ticket 01, with the same limit for project profiles.
- [ ] A job can hand over skills in `skills`, from those the chief is told about. An unknown one refuses the call before any worker starts. A job can't add tools.
- [ ] A continued worker keeps its recorded skills.
- [ ] `agents.off` hides an agent from the chief, and `agents.enabled: false` all of them. With all off, the tool definitions are the same size as before 0.6.0. A project can't set either.
- [ ] With ten agents and the `skills` parameter, the definitions stay within the spec's budgets.
- [ ] Each reviewer reports findings with file, line, what goes wrong and how sure it is, and says so plainly when it finds nothing.

**Notes:** keep each profile under about 150 words. Say what this agent does differently, and leave out what `SYSTEM.md` already says.
