# 07: Agents in Settings

GitHub: #273

**Release:** 0.7.0

**What to build:** an Agents page where a developer sees every agent and changes them without knowing the file format.

**Blocked by:** 02, 03, 12

**Covers stories:** 3, 4, 7, 10, 14, 15, 16

**Status:** ready-for-agent

- [ ] One row per agent: name, what it is for, access, and the model it would use now. Where it comes from shows only when it isn't built in.
- [ ] Plain words: "Can change files", and "Model: Automatic (gpt-6-luna)". An agent on a dearer model than your default says so.
- [ ] Opening one shows its instructions, tools, skills, strength or pinned model, effort and limits.
- [ ] Editing a built-in saves a file of yours that extends it with only what you changed. **Reset** removes that file after asking.
- [ ] **New agent** starts empty or from an existing one. **Duplicate** does the same from a row.
- [ ] Tools and skills are picked from lists of what is there, with a tick for each. Beside them is roughly what they add to each request.
- [ ] An agent can be turned off and on, and one switch does it for all.
- [ ] The page opens with one line from ticket 12, such as "34 jobs in 30 days, about 41,000 tokens saved (estimate)". It is not there without any jobs. Opening it shows the table.
- [ ] Opening an agent shows its own figures: jobs, cost per job and how its changes turned out. Measured figures and estimates look different, and an estimate says on request how it was made.
- [ ] An agent with 10 or more decided changes, at least half of them discarded, gets one plain line saying so. Nothing is turned off automatically.
- [ ] Save for yourself or for this project. A project agent that replaces one of yours or a built-in says so.
- [ ] A broken file is listed with its problem and can be opened.
- [ ] Model names come from the accounts' lists. Which other providers agents may use is chosen here.
- [ ] Changes apply to new sessions, and the page says so.
- [ ] The figures load after the page and never hold it up.
- [ ] Usable by keyboard and at 320 px. Follows the chosen design in light and dark.

**Notes:** keep the page calm: each fact once, details behind a click.
