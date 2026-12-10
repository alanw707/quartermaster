# 12: The Settings screen

**What to build:** A Settings screen that edits the same files the engine reads, never storing a setting anywhere else. It has these sections:
- **General:** every setting, showing the value in effect and its source (`default`, `user` or `project`, for a chosen folder). It can set a value at the user or project layer, or clear one.
- **Prompts:**
  - the exact system prompt and tool definitions a new session in a chosen folder would get, each part labelled with its source file;
  - opening a source in the editor;
  - copying a built-in file to the user or project layer to change it.
- **Permissions:** user and project "always allow" rules, each removable.
- **Network:** the network log, newest first.

Project-sourced values, prompts and rules are visibly marked.

**Blocked by:** 02, 03, 04, 05, 08

**Status:** todo

**Covers stories:** 15, 21, 26, 44–46

- [ ] Routes:
  - config read (merged, with sources);
  - config write (one key, at one layer);
  - prompt preview (`?cwd=`);
  - prompt copy;
  - permission rules list and delete.
- [ ] A write keeps the file's other keys and formatting where it can (2-space JSON), and refuses a value of the wrong type with the reason.
- [ ] A hand edit to a config file shows on the screen's next load. Nothing is cached across loads.
- [ ] The prompt preview equals the first request's system prompt and tools for a session then started in that folder (test it byte for byte).
- [ ] Playwright tests:
  - changing a setting writes the file and shows its new source;
  - a project value marked as such;
  - the preview matching a real first request;
  - removing a rule;
  - the network log listing a login's calls.
