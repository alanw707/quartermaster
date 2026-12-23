/** What each tool beside the conversation does, and the words people look for it by. */
import type { DrawerTab } from "./drawer.ts";

export const TOOL_WORDS: Record<DrawerTab, { description: string; aliases: string }> = {
  browser: { description: "Open project files, Markdown, media or a website", aliases: "folder directory browse path address url localhost preview md image photo audio video" },
  terminal: { description: "Run commands in the project folder", aliases: "shell powershell console command line prompt" },
  usage: { description: "See token costs and remaining context", aliases: "price budget spend tokens" },
  changes: { description: "Review edits, restore files or open a pull request", aliases: "undo revert diff history pr github commit push ci" },
  checks: { description: "See test results and verification failures", aliases: "verify tests failed" },
  inspector: { description: "Inspect model requests and responses", aliases: "payload logs debug prompt" },
  handoff: { description: "Continue work with a fresh context", aliases: "hand off transfer" },
  workers: { description: "Review delegated work and accept changes", aliases: "team agents subagents delegate" },
  proposals: { description: "Review suggested improvements across sessions", aliases: "suggestions feedback" },
};
