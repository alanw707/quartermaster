# 07: Agents in Settings

GitHub: #273

**What to build:** an Agents page where a developer sees every agent and changes them without knowing the file format.

**Blocked by:** 02, 03

**Covers stories:** 3, 4, 7, 10

**Status:** ready-for-agent

- [ ] One row per agent: name, what it is for, access, and the model it would use now. Where it comes from shows only when it isn't built in.
- [ ] Plain words: "Can change files", and "Model: Automatic (gpt-6-luna)". An agent on a dearer model than your default says so.
- [ ] Opening one shows its instructions, tools, strength or pinned model, effort and limits.
- [ ] Editing a built-in saves a file of yours that extends it with only what you changed. **Reset** removes that file after asking.
- [ ] **New agent** starts empty or from an existing one. **Duplicate** does the same from a row.
- [ ] An agent can be turned off and on.
- [ ] Save for yourself or for this project. A project agent that replaces one of yours or a built-in says so.
- [ ] A broken file is listed with its problem and can be opened.
- [ ] Model names come from the accounts' lists. Which other providers agents may use is chosen here.
- [ ] Changes apply to new sessions, and the page says so.
- [ ] Usable by keyboard and at 320 px. Follows the chosen design in light and dark.

**Notes:** keep the page calm: each fact once, details behind a click.
