import type { SystemSpan } from "../prompt-provenance.ts";

export type AgentSizes = { overhead: number } | { tools: number; skills: number; ordinaryTools: number; ordinarySkills: number };

export function skillChars(spans: readonly SystemSpan[]): number {
  return spans.reduce((n, span) => n + (span.kind.startsWith("skills_") || span.kind.startsWith("always_on_") ? span.end - span.start : 0), 0);
}

export function agentSizes(value: unknown): AgentSizes | undefined {
  if (!value || typeof value !== "object") return;
  const size = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if ("overhead" in value && size(value.overhead)) return { overhead: value.overhead };
  if (!("tools" in value && "skills" in value && "ordinaryTools" in value && "ordinarySkills" in value)) return;
  const { tools, skills, ordinaryTools, ordinarySkills } = value;
  if (size(tools) && size(skills) && size(ordinaryTools) && size(ordinarySkills)) return { tools, skills, ordinaryTools, ordinarySkills };
}
