/**
 * What the Settings screen keeps while the page is open: the folder whose
 * project layer it shows, and the section shown. Never the settings
 * themselves: every section reads them from the core each time it is shown,
 * so a hand edit to a file shows at the next load.
 */
import { signal } from "@preact/signals";

export type SettingsSection = "general" | "appearance" | "prompts" | "permissions" | "extensions" | "skills" | "mcp" | "memory" | "network";

export const SETTINGS_SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: "general", label: "General" },
  { id: "appearance", label: "Appearance" },
  { id: "prompts", label: "Prompts" },
  { id: "permissions", label: "Permissions" },
  // Milestone five (ticket 11).
  { id: "extensions", label: "Extensions" },
  { id: "skills", label: "Skills" },
  { id: "mcp", label: "MCP" },
  { id: "memory", label: "Memory" },
  { id: "network", label: "Network" },
];

/** The project folder the screen shows (its `.quartermaster/` layer), empty for the user's layer only. */
export const settingsFolder = signal("");

/** The section shown. */
export const settingsSection = signal<SettingsSection>("general");

/** A search to open the General section with, from the sidebar's search. */
export const settingsSearch = signal("");

/** Words a section is found by. Its static control labels only: never loaded prompts, logs, keys or memory text. */
export const SECTION_WORDS: Record<Exclude<SettingsSection, "general">, string> = {
  appearance: "zoom size bigger larger smaller text font theme design colour color accent dark light mode watch log prompt book transit layout density compact bubbles time gutter marks",
  extensions: "addons plugins tools tools.core extensions.off enable disable built-in write to",
  mcp: "servers tools integrations mcp.off enable disable refresh all catalogue status write to",
  memory: "memories verification verify approve edit retire supersede search pinned proposals conflict expired",
  network: "logs connections diagnostics requests duration status errors",
  permissions: "permission rules access safety approvals allow deny remove prefix commands",
  prompts: "system instructions templates preview copy custom file project user append_system.md system.md persona",
  skills: "commands instructions skills.off enable disable refresh write to",
};
