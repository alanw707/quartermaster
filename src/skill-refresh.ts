import { validSystemSpans, type SystemSpan } from "./prompt-provenance.ts";
import type { SessionEvent } from "./record.ts";
import { skillsText, type Skill } from "./skills.ts";

/** Renders the system prompt for a skill list (`SessionPrompts.renderSystem` in prompts.ts). */
export type SystemRenderer = (skills: readonly Skill[]) => { systemPrompt: string; systemSpans: SystemSpan[] };

export function promptBuilder() {
  let systemPrompt = "";
  const systemSpans: SystemSpan[] = [];
  return {
    get systemPrompt() { return systemPrompt; },
    add(text: string, kind: SystemSpan["kind"], source: string) {
      if (!text) return;
      const start = systemPrompt.length;
      systemPrompt += text;
      systemSpans.push({ start, end: systemPrompt.length, kind, source });
    },
    trimEnd() {
      systemPrompt = systemPrompt.trimEnd();
      while (systemSpans.length && systemSpans.at(-1)!.start >= systemPrompt.length) systemSpans.pop();
      if (systemSpans.length) systemSpans.at(-1)!.end = systemPrompt.length;
    },
    result: () => ({ systemPrompt, systemSpans }),
  };
}

type Part = Pick<SystemSpan, "kind" | "source"> & (
  { text: string } | { start: number; end: number } | { trimCatalogue: boolean }
);
export type SkillLayout = { sharePaths: boolean; empty: Part[]; listed: Part[] };
type Rendered = ReturnType<SystemRenderer>;

/** Empty placeholders can remove entire lines. Capture both layouts while the
 * templates are available, referencing unchanged text in the recorded prompt.
 * The sample is located by span, never by searching for a magic string. */
export function captureSkillLayout(original: string, render: (catalogue: string) => Rendered, sharePaths: boolean): SkillLayout {
  function parts({ systemPrompt, systemSpans }: Rendered): Part[] {
    return systemSpans.map(({ kind, source, start, end }) => {
      const text = systemPrompt.slice(start, end);
      if (kind === "skills_catalogue") return { kind, source, trimCatalogue: !text.endsWith("\n") };
      const offset = original.indexOf(text);
      return offset < 0 ? { kind, source, text } : { kind, source, start: offset, end: offset + text.length };
    });
  }
  return { sharePaths, empty: parts(render("")), listed: parts(render("\nskill\n")) };
}

export function recordedSkillRenderer(start: SessionEvent): SystemRenderer {
  const original = String(start.systemPrompt);
  const layout = start.skillLayout as SkillLayout | undefined;
  return skills => {
    const catalogue = skillsText(skills, layout?.sharePaths);
    let parts: Part[];
    if (layout) parts = catalogue ? layout.listed : layout.empty;
    else {
      // Legacy records have only the rendered spans. Never claim a successful
      // insertion when there is no recorded slot for the new catalogue.
      const spans = (start.promptProvenance as { system?: SystemSpan[] } | undefined)?.system;
      if (!validSystemSpans(original, spans) || (catalogue && !spans.some(s => s.kind === "skills_catalogue")))
        throw new Error("This older session has no skill layout. Start a new chat to refresh skills.");
      parts = spans.filter(s => catalogue || s.kind !== "skills_heading").map(span => span.kind === "skills_catalogue"
        ? { ...span, trimCatalogue: !original.slice(span.start, span.end).endsWith("\n") } : span);
    }
    const builder = promptBuilder();
    for (const part of parts) {
      const text = "trimCatalogue" in part ? (part.trimCatalogue ? catalogue.trimEnd() : catalogue)
        : "text" in part ? part.text : original.slice(part.start, part.end);
      builder.add(text, part.kind, part.source);
    }
    return builder.result();
  };
}
