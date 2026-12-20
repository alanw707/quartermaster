export const SYSTEM_SPAN_KINDS = ["base_instructions", "persona", "instruction_file", "skills_heading", "skills_catalogue", "startup_memory", "always_on_heading", "always_on_skill"] as const;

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

export function validSystemSpans(prompt: string, spans: unknown): spans is SystemSpan[] {
  if (!Array.isArray(spans)) return false;
  let end = 0;
  for (const span of spans) {
    if (!span || typeof span !== "object" || span.start !== end || !Number.isInteger(span.end) || span.end <= end || span.end > prompt.length ||
        !SYSTEM_SPAN_KINDS.includes(span.kind) || typeof span.source !== "string" || !span.source) return false;
    end = span.end;
  }
  return end === prompt.length;
}
