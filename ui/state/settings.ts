/**
 * What the Settings screen keeps while the page is open: the folder whose
 * project layer it shows, and the section shown. Never the settings
 * themselves: every section reads them from the core each time it is shown,
 * so a hand edit to a file shows at the next load.
 */
import { signal } from "@preact/signals";

export type SettingsSection = "general" | "prompts" | "permissions" | "extensions" | "skills" | "mcp" | "memory" | "network";

export const SETTINGS_SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: "general", label: "General" },
  { id: "prompts", label: "Prompts" },
  { id: "permissions", label: "Permissions" },
  // Milestone five (ticket 11).
  { id: "extensions", label: "Extensions" },
  { id: "skills", label: "Skills" },
  { id: "mcp", label: "MCP" },
  { id: "memory", label: "Memory" },
  { id: "network", label: "Network" },
];

// Public labels and fixed selectors only. Never build this index from the DOM,
// config values, file paths, server names, prompt bodies, logs or memories.
type Destination = [label: string, selector: string, aliases?: string];
const destinations: Record<SettingsSection, Destination[]> = {
  general: [["Configuration files", ".config-paths summary", "config.json user project paths"]],
  extensions: [
    ["Enable extensions", ".settings-item-head .switch", "addons plugins extensions.off disable built-in"],
    ["Send tools in full", ".settings-tools .switch", "tools.core tool_search"],
    ["Switches write to", "#write-to", "layer"],
  ],
  skills: [
    ["Refresh skills", "#refresh-skills"],
    ["Skill folders", ".skills-folders summary", "paths"],
    ["Enable skills", "#skills-table .switch", "commands instructions skills.off disable"],
    ["Switches write to", "#write-to", "layer"],
  ],
  mcp: [
    ["Refresh all", "#refresh-mcp", "servers tools catalogue status"],
    ["Enable servers", "#mcp-table .switch", "integrations mcp.off disable"],
    ["Switches write to", "#write-to", "layer"],
  ],
  memory: [
    ["Search memory", "#memory-search", "memories"],
    ["Memory details and actions", ".memory-open", "memories verification verify approve edit retire supersede delete pinned proposals conflict expired"],
  ],
  permissions: [
    ["Remove rule", "#permission-rules button", "rules access safety approvals allow deny prefix commands"],
    ["Rule files", ".file-path button", "permissions.json"],
  ],
  prompts: [
    ["System prompt", "#system-heading", "instructions preview append_system.md"],
    ["Tool definitions", "#definitions-heading", "preview"],
    ["Skills catalogue", "#skills-heading"],
    ["Startup memory", "#memory-heading"],
    ["Copy prompt files", "#prompt-files button:enabled", "templates custom project user system.md persona"],
  ],
  network: [
    ["Network log", "#network-log", "logs connections diagnostics requests duration status errors"],
    ["Older calls", "#older-calls"],
  ],
};

export function matchingControls(words: string[]) {
  return SETTINGS_SECTIONS.flatMap(({ id, label }) => {
    const matches = destinations[id].filter(([name, , aliases]) => {
      const text = `${label} ${name} ${aliases ?? ""}`.toLowerCase();
      return words.every(word => text.includes(word));
    });
    return matches.map(([name, selector]) => ({ id, label, name, selector, unique: matches.length === 1 }));
  });
}

/** The project folder the screen shows (its `.quartermaster/` layer), empty for the user's layer only. */
export const settingsFolder = signal("");

/** The section shown. */
export const settingsSection = signal<SettingsSection>("general");
