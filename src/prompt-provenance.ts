/** UTF-16 offsets in session_start.systemPrompt, not offsets in the provider's JSON. */
export type SystemSpan = {
  start: number;
  end: number;
  kind: "base_instructions" | "instruction_file" | "skills_catalogue";
  source: string;
};

export type PromptProvenance = {
  version: 1;
  system: SystemSpan[];
  /** MCP bridge registrations, not a list of definitions sent. The Inspector checks the wire separately. */
  mcp: { name: string; server: string }[];
};
