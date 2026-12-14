export const SYSTEM_SPAN_KINDS = ["base_instructions", "persona", "instruction_file", "skills_heading", "skills_catalogue", "startup_memory"] as const;

/** UTF-16 offsets in session_start.systemPrompt, not offsets in the provider's JSON. */
export type SystemSpan = {
  start: number;
  end: number;
  kind: (typeof SYSTEM_SPAN_KINDS)[number];
  source: string;
};

export type PromptProvenance = {
  version: 1;
  system: SystemSpan[];
  /** MCP bridge registrations, not a list of definitions sent. The Inspector checks the wire separately. */
  mcp: { name: string; server: string }[];
};
