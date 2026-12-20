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
