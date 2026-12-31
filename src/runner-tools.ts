import { CompactCalls, compactDefinition } from "./tools/compact.ts";
import { type AgentTool } from "@mariozechner/pi-agent-core";
import { describeTools, readOnlyCall, type ReadOnly, type UndescribedTool } from "./tools/index.ts";
import { UnusableRecord } from "./session-facts.ts";
import { ReadAhead } from "./tools/read-ahead.ts";
import { familySpecs, restoredTools, sentTools, withDefinition, type ToolMake, type ToolSpec } from "./tools/registry.ts";
import type { SessionOptions } from "./session-options.ts";
import { projectFileName } from "./settings.ts";
import { environmentOf, fillPlaceholders, resolvePrompt, sessionPrompts, toolPromptName } from "./prompts.ts";
import { catalogueText, compactSearch, createLookup, evidencePlacement, splitTools, TOOL_SEARCH, USE_TOOL } from "./lookup.ts";
import { type RunnerContext } from "./runner-contract.ts";
import type { setup, prepareProject } from "./runner-setup.ts";
import type { prepareFamilies } from "./runner-families.ts";

export function installTools(this: RunnerContext, options: SessionOptions, recorded: ReturnType<typeof setup>["recorded"], project: ReturnType<typeof prepareProject>, families: ReturnType<typeof prepareFamilies>) {
  const { on, available, agents, toolInterface, found, loading } = project;
  const { code, browser, web, delegate, steerableDelegate, stageTools, extensionTools, sourced, late, lateNames, memoryStart } = families;
  const { settings } = this.settings;
  const { shell, connection } = this;
  // The resident families, each made as a new session describes it or with a continued one's recorded definition.
  let describe = (name: string): string => name;
  const residentMake = (tool: UndescribedTool<any>, { definition }: ToolMake) =>
    definition ? withDefinition(tool as AgentTool<any>, definition) : describeTools([tool], describe)[0]!;
  const residents = (): ToolSpec[] => [
    ...familySpecs("code", code, residentMake),
    ...familySpecs("browser", browser, residentMake),
    ...familySpecs("web", web, residentMake),
    ...familySpecs("delegate", delegate, residentMake, steerableDelegate ? { wrap: steerableDelegate } : {}),
    ...familySpecs("stage_done", stageTools, residentMake),
  ];
  const extensionReadOnly = (tool: { name: string }) => this.readOnlyTools.has(tool.name);
  let specs: ToolSpec[];
  if (recorded) {
    // A continued session never reads its prompt files again for what it sends: the system
    // prompt and tool definitions are the recorded ones. Only the Handoff texts, which are
    // not in the record, are resolved now, and `session_resumed` names their sources.
    this.prompts = undefined;
    this.handoffPrompts = { handoff: resolvePrompt("HANDOFF.md", this.cwd), handoffRules: resolvePrompt("HANDOFF-RULES.md", this.cwd) };
    this.systemPrompt = recorded.systemPrompt;
    this.renderSystem = recorded.renderSystem;
    // Behind its lookup: the tools `session_start.lookup` names, as far as this version still has them; nothing
    // loaded since joins (ADR-0006). A built-in's description is resolved as a new session's would be.
    const environment = environmentOf(this.cwd, shell.label);
    const describedBuiltin = (tool: UndescribedTool<any>) => ({
      ...tool,
      description: fillPlaceholders(resolvePrompt(toolPromptName(tool.name), this.cwd).text, environment),
    });
    const hidden = recorded.lookup.flatMap((name) => {
      const builtin = available.find((t) => t.name === name);
      return builtin ? [describedBuiltin(builtin)] : extensionTools.filter((t) => t.name === name);
    });
    const recordedDescription = (name: string) => recorded.tools.find((definition) => definition.name === name)?.description ?? "";
    const lookup = recorded.tools.some((definition) => definition.name === TOOL_SEARCH)
      ? createLookup(sourced(hidden), { toolSearch: recordedDescription(TOOL_SEARCH), useTool: recordedDescription(USE_TOOL) }, late)
      : undefined;
    this.lookup = lookup;
    this.hiddenNames = recorded.lookup;
    specs = [
      // A recorded `result_search` sent compact is made compact again, from the description a new session's would have.
      ...familySpecs("builtin", available, (tool, { definition }) =>
        withDefinition(definition?.name === "result_search" && definition.parameters.properties?.query ? compactSearch(describedBuiltin(tool)) : tool as AgentTool<any>, definition!)),
      ...familySpecs("extension", extensionTools, (tool, { definition }) => withDefinition(tool, definition!), { readOnly: extensionReadOnly }),
      ...familySpecs("lookup", lookup?.tools ?? [], (tool, { definition }) => withDefinition(tool, definition!)),
      ...residents(),
    ];
    this.tools = restoredTools(recorded.tools, specs, (name) => {
      throw new UnusableRecord(`the record names a tool this version does not have: ${name}`);
    });
  } else {
    // Which tools sit behind the lookup (ADR-0014), by `tools.core` and `tools.lookup`.
    const evidence = this.previewRules.includes("evidence");
    const placement = evidencePlacement(available, extensionTools, settings.tools, lateNames, evidence);
    const split = splitTools(available, extensionTools, placement.lists);
    this.hiddenNames = split.hidden.map((tool) => tool.name);
    // Without anything behind it there is no lookup: two tools that could find nothing are not sent.
    // A late source counts: its tools are there to be listed (ticket 08).
    const lookupNames = split.hidden.length > 0 || lateNames.length > 0 ? [TOOL_SEARCH, USE_TOOL] : [];
    this.prompts = sessionPrompts({
      cwd: this.cwd,
      shell: shell.label,
      tools: [...available.map((tool) => tool.name), ...lookupNames, ...code.map((tool) => tool.name), ...browser.map((tool) => tool.name), ...web.map((tool) => tool.name), ...delegate.map((tool) => tool.name), ...stageTools.map((tool) => tool.name)],
      catalogue: catalogueText(sourced(split.hidden), lateNames),
      skills: found,
      alwaysOn: loading?.skills ?? [],
      ...(this.bot ? { agent: this.bot.persona } : options.agent ? { agent: { name: `agents/${options.agent.name}.md`, text: options.agent.instructions, source: options.agent.source,
        // Its project file is listed by the chief, not as a prompt file.
        layer: options.agent.layer === "builtin" ? "builtin" as const : "user" as const } } : {}),
      skillCatalogue: settings.skills.catalogue,
      memory: memoryStart!.text,
      evidence,
      codexPrefixTools: evidence && connection.provider === "codex" ? [...split.sent, ...code, ...browser, ...web, ...delegate, ...stageTools] : undefined,
      offerAgents: !!agents?.agents.length,
      shortDescriptions: toolInterface === "short",
    });
    this.handoffPrompts = this.prompts;
    this.systemPrompt = this.prompts.systemPrompt;
    this.renderSystem = this.prompts.renderSystem;
    const descriptions = this.prompts.toolDescriptions;
    describe = (name) => descriptions[name]!;
    const { compactHints } = this.prompts;
    const { hidden } = splitTools(describeTools(available, describe, compactHints), extensionTools, placement.lists);
    this.lookup =
      lookupNames.length > 0 ? createLookup(sourced(hidden), { toolSearch: descriptions[TOOL_SEARCH]!, useTool: descriptions[USE_TOOL]! }, late) : undefined;
    // A lone `result_search` is sent compact when nothing else would be behind a lookup (`evidencePlacement`).
    const sentAs = (tool: AgentTool<any>) => (placement.compact ? compactSearch(tool) : tool);
    // Sent in full: the built-ins, the extension tools `tools.core` names, the lookup's two, the code tools,
    // `browser`, `web_search`, `delegate`, then `stage_done` (FAMILY_ORDER).
    specs = [
      ...familySpecs("builtin", available, (tool) => sentAs(describeTools([tool], describe, compactHints)[0]!),
        { enabled: (tool) => !placement.lists.lookup.includes(tool.name) }),
      ...familySpecs("extension", extensionTools, sentAs, { enabled: (tool) => placement.lists.core.includes(tool.name), readOnly: extensionReadOnly }),
      ...familySpecs("lookup", this.lookup?.tools ?? [], (tool) => tool),
      ...residents(),
    ];
    this.tools = sentTools(specs);
  }
  // Each tool says whether its calls change nothing (finding: `readOnly` on the tool); a hidden built-in too.
  for (const spec of specs) if (spec.family !== "extension") this.declaredReadOnly.set(spec.name, spec.readOnly as ReadOnly | undefined);
  // The session's own wraps, over the whole tool set: the compact interface's arguments (tools/compact.ts),
  // then the read-ahead of pure lookups (tools/read-ahead.ts).
  if (on.compact) {
    const compact = this.compact = new CompactCalls(this.cwd, this.seen);
    this.tools = this.tools.map(tool => {
      const definition = recorded ? tool : compactDefinition(tool);
      if (tool.name !== "edit" && tool.name !== "tasks") return definition;
      return { ...definition, prepareArguments: (raw: unknown) => compact.expand(tool.name, raw) };
    });
  }
  const readAhead = (this.readAhead = new ReadAhead(() => this.tools, this.readOnlyCall, () => !this.extensions.events.handles("tool_call")));
  this.tools = this.tools.map((tool) => (ReadAhead.wraps(tool.name) ? readAhead.wrap(tool) : tool));
  const handoffProjectFiles = Object.values(this.handoffPrompts)
    .filter((prompt) => prompt.layer === "project")
    .map((prompt) => projectFileName("prompts", prompt.name));
  this.projectFiles.push(...(this.prompts ? this.prompts.projectFiles : handoffProjectFiles));
  // A worker's own record says when a project's text is in its prompt.
  if (options.agent?.layer === "project" && !options.agent.source.startsWith("extension ")) this.projectFiles.push(projectFileName("agents", `${options.agent.name}.md`));
  this.projectFiles.push(...options.extensions.projectFiles);
}
