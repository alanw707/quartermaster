# 02: The ten specialists, held to their tools

GitHub: #268

**What to build:** the built-in agents in the spec's table, each limited to its tools by Quartermaster and not just by its instructions.

**Blocked by:** 01

**Covers stories:** 1, 2

**Status:** ready-for-agent

- [ ] The ten built-ins are files in `prompts/agents/`, written to the same rules as a developer's own.
- [ ] A job's `agent` becomes required for new sessions, now that there is one for every kind of job.
- [ ] Each built-in says when to use it and when another fits better, along the lines in the spec.
- [ ] The three reviewers extend one shared base. The base can be extended but isn't offered to the chief.
- [ ] A tool outside `tools` is not sent and can't be reached through `tool_search` or `use_tool`, for built-in, code, browser, web, extension and MCP tools alike.
- [ ] A continued worker, and tools an extension lists later, are held to the same list.
- [ ] `shell` brings `job`. `read`, `write` and `edit` limit the `file` tool. Tested with each tool interface.
- [ ] A name in `tools` that doesn't exist is a notice, not a failure: another computer may lack an extension. When an extension lists tools later, the notice waits until it has.
- [ ] `researcher` can search the web in a read-only job on Codex and Anthropic. Its writes are still refused. Under `ask` the search asks through the chief; under `yolo` it doesn't.
- [ ] A read-only worker whose profile doesn't name `web_search` still doesn't get it.
- [ ] The researcher's report reaches the chief labelled as untrusted. It is told never to put file contents or secrets in a query. Tested with a page that contains an instruction.
- [ ] `agents.off` hides an agent from the chief. A project can't set it.
- [ ] Each reviewer reports findings with file, line, what goes wrong and how sure it is, and says so plainly when it finds nothing.

**Notes:** keep each profile under about 150 words. Say what this agent does differently, and leave out what `SYSTEM.md` already says.
