import { resolvePrompt, type SessionPrompts } from "./prompts.ts";
import { validSystemSpans, type SystemSpan } from "./prompt-provenance.ts";
import type { SessionEvent } from "./record.ts";
import { skillsText } from "./skills.ts";

/** Continued chats have recorded spans rather than the original template files. */
export function recordedSkillRenderer(start: SessionEvent): SessionPrompts["renderSystem"] {
  const original = String(start.systemPrompt);
  const spans = (start.promptProvenance as { system?: SystemSpan[] } | undefined)?.system;
  return skills => {
    if (!validSystemSpans(original, spans)) throw new Error("This older session has no prompt layout. Start a new chat to refresh skills.");
    const systemSpans: SystemSpan[] = [];
    let systemPrompt = "";
    const add = (text: string, kind: SystemSpan["kind"], source: string) => {
      if (!text) return;
      systemSpans.push({ start: systemPrompt.length, end: systemPrompt.length + text.length, kind, source });
      systemPrompt += text;
    };
    const catalogue = skillsText(skills, spans.some(s => s.kind === "skills_catalogue" && original.slice(s.start, s.end).includes("<name>")));
    for (const span of spans) {
      const text = original.slice(span.start, span.end);
      if (span.kind === "skills_heading" && !catalogue) continue;
      if (span.kind === "skills_catalogue") {
        add(text.endsWith("\n") ? catalogue : catalogue.trimEnd(), span.kind, span.source);
      } else add(text, span.kind, span.source);
      if (span.source === "SYSTEM.md: builtin" && catalogue && !spans.some(s => s.kind === "skills_catalogue")) {
        const heading = resolvePrompt("SKILLS-HEADING.md", String(start.cwd));
        if (heading.text.trim()) add("\n" + heading.text, "skills_heading", heading.layer === "builtin" ? "SKILLS-HEADING.md: builtin" : heading.source);
        add(catalogue.trimEnd(), "skills_catalogue", "Discovered skills");
      }
    }
    return { systemPrompt, systemSpans };
  };
}
