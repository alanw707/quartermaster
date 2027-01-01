import { captureSkillLayout, promptBuilder, type SkillLayout } from "./skill-refresh.ts";
import type { SystemSpan } from "./prompt-provenance.ts";
import { dirname, join, relative, resolve, sep } from "node:path";
import { projectFileName } from "./settings.ts";
import { discoverSkills, skillsText, type FoundSkills, type Skill } from "./skills.ts";
import { type PromptText, toolPromptName, resolvePrompt, appendSystemFiles, type InstructionFile, findInstructionFiles, instructionsText, instructionSection, type Environment, environmentOf, SYSTEM_PLACEHOLDERS, TOOL_PLACEHOLDERS, HANDOFF_RULES_PLACEHOLDERS, fillPlaceholders, renderPlaceholders, spanSource, placeholderNotice } from "./prompt-files.ts";
export * from "./builtin-prompts.ts";
export * from "./prompt-files.ts";

// ---------------------------------------------------------------- session

/** Everything a session reads from prompt files, resolved once at its start. */
export type SessionPrompts = {
  skillLayout: SkillLayout;
  renderSystem(skills: readonly Skill[]): { systemPrompt: string; systemSpans: SystemSpan[] };
  compactHints: boolean;
  systemPrompt: string;
  systemSpans: SystemSpan[];
  system: PromptText;
  persona?: PromptText;
  skillsHeading?: PromptText;
  /** The heading over the always-on skills' bodies, when any were loaded. */
  alwaysOnHeading?: PromptText;
  /** The skills whose bodies the system prompt holds (`skills.alwaysOn`, issue #101), in order. */
  alwaysOn: Skill[];
  appendSystem: PromptText[];
  instructions: InstructionFile[];
  skills: Skill[];
  environment: Environment;
  tools: Record<string, PromptText>;
  toolDescriptions: Record<string, string>;
  handoff: PromptText;
  handoffRules: PromptText;
  sources: Record<string, string>;
  projectFiles: string[];
  notices: string[];
};

export type SessionPromptOptions = {
  cwd: string;
  shell: string;
  tools: readonly string[];
  skills?: FoundSkills;
  /** Skills whose bodies go into the system prompt, chosen by `alwaysOnSkills` (issue #101). */
  alwaysOn?: readonly Skill[];
  /** A worker's agent instructions: in the persona's place, or after a custom SYSTEM.md, which has none. */
  agent?: PromptText;
  /** `skills.catalogue`: `names` advertises skills without their paths. */
  skillCatalogue?: "paths" | "names";
  catalogue?: string;
  now?: Date;
  memory?: string;
  offerAgents?: boolean;
  shortDescriptions?: boolean;
  evidence?: boolean;
  /** Visible schemas only, before compact annotations. */
  codexPrefixTools?: readonly { name: string; parameters: unknown }[];
};

/** Resolve a fresh session or preview. Skill refresh reuses the captured templates. */
export function sessionPrompts(options: SessionPromptOptions): SessionPrompts {
  const { cwd } = options;
  const system = resolvePrompt("SYSTEM.md", cwd);
  const handoff = resolvePrompt("HANDOFF.md", cwd);
  const handoffRules = resolvePrompt("HANDOFF-RULES.md", cwd);
  const appends = appendSystemFiles(cwd);
  const builtin = system.layer === "builtin";
  const routing = options.agent?.name === "bots/quartermaster.md" ? resolvePrompt("LEAD.md", cwd) : undefined;
  const persona = options.agent ?? (builtin ? resolvePrompt("PERSONA.md", cwd) : undefined);
  const instructionFiles = findInstructionFiles(cwd);
  const environment = environmentOf(cwd, options.shell, options.now);
  const found = options.skills ?? discoverSkills(cwd);

  const memory = options.memory ?? "";
  const compact = !!options.evidence && !!options.codexPrefixTools;
  // Only the catalogue changes. Keep the original templates, environment, instructions and memory.
  // Only the built-in prompt carries the heading that says how to read `skill:<name>`; a custom SYSTEM.md
  // keeps each skill's path, so the model can still find it.
  // A SKILLS-HEADING.md of the user's own is kept, with paths, unless they also wrote the names heading.
  const ownHeading = builtin && options.skillCatalogue === "names"
    && resolvePrompt("SKILLS-HEADING.md", cwd).layer !== "builtin" && resolvePrompt("SKILLS-HEADING-NAMES.md", cwd).layer === "builtin";
  const byName = builtin && options.skillCatalogue === "names" && !ownHeading;
  const heading = builtin ? resolvePrompt(byName ? "SKILLS-HEADING-NAMES.md" : "SKILLS-HEADING.md", cwd) : undefined;
  const sharePaths = compact && heading?.layer === "builtin" && !byName;
  // Always-on skills (issue #101): their bodies, fixed at the start, before the catalogue, so a skill refresh
  // (which changes only the catalogue) leaves the prompt's prefix through them as it was.
  const alwaysOn = [...(options.alwaysOn ?? [])];
  const alwaysOnHeading = alwaysOn.length > 0 ? resolvePrompt("ALWAYS-ON-HEADING.md", cwd) : undefined;
  // `tail` closes the last body with a line break, so the next part's own break leaves a blank line.
  const addAlwaysOn = (add: (text: string, kind: SystemSpan["kind"], source: string) => void, lead: string, tail = "") => {
    if (!alwaysOnHeading) return;
    add(lead + alwaysOnHeading.text.trimEnd(), "always_on_heading", spanSource(alwaysOnHeading));
    for (const [i, skill] of alwaysOn.entries()) {
      add(`\n## ${skill.name} (${skill.path})\n${skill.body}${i === alwaysOn.length - 1 ? tail : ""}`, "always_on_skill", skill.path);
    }
  };
  const renderCatalogue = (skills: string) => {
    const skillsHeading = skills ? heading : undefined;
    const values = { ...environment, instructions: instructionsText(instructionFiles), skills, memory };
    const builder = promptBuilder();
    const { add } = builder;
    const memorySource = "Memory index";
    const skillsSource = "Discovered skills";

    if (builtin) {
      const addLine = (text: string, kind: SystemSpan["kind"], source: string, gap = "\n") => {
        if (text) add((builder.systemPrompt ? gap : "") + text, kind, source);
      };
      // The role, rules and environment lead; the persona after them only sets tone and style.
      const template = environment.gitBranch ? system.text : system.text.replace(" (branch: {{gitBranch}})", "");
      addLine(fillPlaceholders(template, environment), "base_instructions", spanSource(system));
      if (persona) addLine(persona.text.trimEnd(), "persona", spanSource(persona), "\n\n");
      if (routing) addLine(routing.text.trimEnd(), "persona", spanSource(routing), "\n\n");
      addAlwaysOn(add, builder.systemPrompt ? "\n\n" : "", "\n");
      if (skillsHeading) {
        const heading = skillsHeading.text;
        if (heading.trim()) {
          addLine(heading, "skills_heading", spanSource(skillsHeading));
          add(skills, "skills_catalogue", skillsSource);
        } else {
          addLine(skills.slice(1), "skills_catalogue", skillsSource);
        }
      }
      // Only abbreviate a single local heading. Retain the full path in its span.
      for (const [i, file] of instructionFiles.entries()) {
        const local = instructionFiles.length === 1 && file.layer === "folder" && dirname(file.path) === resolve(cwd);
        addLine(local ? relative(cwd, file.path) + "\n" + file.text : instructionSection(file), "instruction_file", file.path, i ? "\n\n" : "\n");
      }
      addLine(memory.trimEnd(), "startup_memory", memorySource);
      // As before, trim the complete built-in portion before joining an append.
      builder.trimEnd();
    }

    // Preserve custom inline, repeated and omitted placeholders, recording
    // each actual substitution rather than searching the finished text.
    const render = (prompt: PromptText) => {
      const source = spanSource(prompt);
      const spans: SystemSpan[] = [];
      const track = (start: number, text: string, kind: SystemSpan["kind"], source: string) => {
        spans.push({ start, end: start + text.length, kind, source });
      };
      const text = renderPlaceholders(prompt.text, values, undefined, (name, offset) => {
        if (name === "skills") track(offset, skills, "skills_catalogue", skillsSource);
        if (name === "memory") track(offset, memory, "startup_memory", memorySource);
        if (name === "instructions") for (const file of instructionFiles) {
          const section = instructionSection(file);
          track(offset, section, "instruction_file", file.path);
          offset += section.length + 2;
        }
      }).trimEnd();
      if (!text) return false;
      let separator = builder.systemPrompt ? "\n\n" : "";
      let end = 0;
      for (const span of spans) {
        if (span.start >= text.length) break;
        add(separator + text.slice(end, span.start), "base_instructions", source);
        separator = "";
        end = Math.min(span.end, text.length);
        add(text.slice(span.start, end), span.kind, span.source);
      }
      add(separator + text.slice(end), "base_instructions", source);
      return true;
    };
    if (!builtin) {
      render(system);
      if (persona) add((builder.systemPrompt ? "\n\n" : "") + persona.text.trimEnd(), "persona", spanSource(persona));
      if (routing) add("\n\n" + routing.text.trimEnd(), "persona", spanSource(routing));
    }
    const appendSystem = appends.filter(render);
    // A custom SYSTEM.md has no place for them, so they follow everything else.
    if (!builtin) addAlwaysOn(add, builder.systemPrompt ? "\n\n" : "");
    return { ...builder.result(), appendSystem, skillsHeading };
  };
  const catalogueOptions = { loaded: alwaysOn.map((skill) => skill.path), names: byName };
  const renderSystem = (available: readonly Skill[]) => renderCatalogue(skillsText(available, sharePaths, catalogueOptions));
  const { systemPrompt, systemSpans, appendSystem, skillsHeading } = renderSystem(found.skills);
  const skillLayout = captureSkillLayout(systemPrompt, renderCatalogue, sharePaths, catalogueOptions);
  const hasSpan = (kind: SystemSpan["kind"]) => systemSpans.some(span => span.kind === kind);
  const appliedPersona = hasSpan("persona") ? persona : undefined;
  const appliedSkillsHeading = hasSpan("skills_heading") ? skillsHeading : undefined;
  const instructions = hasSpan("instruction_file") ? instructionFiles : [];
  // Small Codex sessions lost their early cache hits when both help and field
  // hints were shortened. Keep useful guidance instead of padding or changing
  // definitions mid-session. This is a local heuristic, not a provider limit.
  const keepHints = !!options.evidence && !!options.codexPrefixTools &&
    systemPrompt.length + JSON.stringify(options.codexPrefixTools.map(({ name, parameters }) => ({ name, parameters }))).length < 7000;
  const tools = Object.fromEntries(options.tools.map((tool) => {
    const prompt = resolvePrompt(toolPromptName(tool, options.shortDescriptions), cwd);
    if (tool === "delegate" && prompt.layer === "builtin") {
      const text = prompt.text.replace(/\{\{agents\}\}([\s\S]*?)\{\{\/agents\}\}/, options.offerAgents ? "$1" : "");
      return [tool, { ...prompt, text }] as const;
    }
    if (options.evidence && !options.shortDescriptions && prompt.layer === "builtin" &&
      ["read", "write", "edit", "shell", "job", "ls", "find", "grep", "memory_search", "memory_get", "tool_search", "use_tool"].includes(tool)) {
      if (keepHints && (tool === "memory_search" || tool === "shell")) return [tool, prompt] as const;
      if (["read", "edit", "write"].includes(tool)) {
        if (!options.tools.includes("read")) return [tool, prompt] as const;
        return [tool, resolvePrompt(`tools/evidence/${tool}.md`, cwd)] as const;
      }
      const name = toolPromptName(tool, true);
      if (name !== prompt.name) return [tool, resolvePrompt(name, cwd)] as const;
    }
    return [tool, prompt] as const;
  }));
  const toolDescriptions = Object.fromEntries(
    Object.entries(tools).map(([tool, prompt]) => [tool, fillPlaceholders(prompt.text, { ...environment, catalogue: options.catalogue ?? "" }).trimEnd()]),
  );

  const used = [system, ...(routing ? [routing] : []), ...(appliedPersona ? [appliedPersona] : []), ...(appliedSkillsHeading ? [appliedSkillsHeading] : []), ...(alwaysOnHeading ? [alwaysOnHeading] : []), handoff, handoffRules, ...Object.values(tools)];
  const sources = Object.fromEntries(used.map((prompt) => [prompt.name, prompt.source]));
  const projectFiles = [
    ...used.filter((prompt) => prompt.layer === "project").map((prompt) => projectFileName("prompts", ...prompt.name.split("/"))),
    ...appendSystem.filter((prompt) => prompt.layer === "project").map(() => projectFileName("APPEND_SYSTEM.md")),
    // The project's skills reach the system prompt too: listed, as every project file is (ADR-0012).
    ...found.skills.filter((skill) => skill.layer === "project").map((skill) => relative(cwd, skill.path).split(sep).join("/")),
  ];
  const notices = [
    ...[system, ...appends].map((prompt) => placeholderNotice(prompt, SYSTEM_PLACEHOLDERS)),
    placeholderNotice(handoffRules, HANDOFF_RULES_PLACEHOLDERS),
    ...Object.values(tools).map((prompt) => placeholderNotice(prompt, TOOL_PLACEHOLDERS)),
    ...found.notices,
    ownHeading ? "skills.catalogue \"names\" kept your SKILLS-HEADING.md, with paths: write a SKILLS-HEADING-NAMES.md to list skills by name." : undefined,
  ].filter((notice): notice is string => notice !== undefined);

  return { renderSystem, skillLayout, compactHints: !!options.evidence && !keepHints, systemPrompt, systemSpans, system, ...(appliedPersona ? { persona: appliedPersona } : {}), ...(appliedSkillsHeading ? { skillsHeading: appliedSkillsHeading } : {}), ...(alwaysOnHeading ? { alwaysOnHeading } : {}), alwaysOn, appendSystem, instructions, skills: found.skills, environment, tools, toolDescriptions, handoff, handoffRules, sources, projectFiles, notices };
}
