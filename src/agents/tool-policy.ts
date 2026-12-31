import { FILE, FILE_OPS } from "../tools/file-op.ts";
import { TOOL_NAMES } from "../settings-defaults.ts";
import { CODE_TOOL_NAMES } from "../code/tools.ts";

const known = new Set<string>([...TOOL_NAMES, ...CODE_TOOL_NAMES, FILE, "job", "browser", "web_search", "tasks",
  "tool_search", "use_tool", "delegate", "stage_done", "memory_search", "memory_get", "result_search"]);

/** Don't start an MCP server just to validate a name, or report missing tools if listing failed. */
export function toolDiscovery(names: readonly string[], registered: readonly { name: string }[], sourceCount: number) {
  const missing = new Set(names.map(name => name.replace(/^-/, "")).filter(name => name !== "all" && !known.has(name)));
  for (const tool of registered) missing.delete(tool.name);
  const listed = new Set<number>();
  return {
    listed(index: number, tools: readonly { name: string }[]) {
      for (const tool of tools) missing.delete(tool.name);
      listed.add(index);
    },
    notice: () => listed.size === sourceCount && missing.size ? `Unknown agent tools: ${[...missing].join(", ")}.` : undefined,
  };
}

/** Continuations use the original ceiling, not a possibly edited profile. */
export function recordedAgentTools(agent: unknown): string[] | undefined {
  if (agent === undefined) return;
  if (!agent || typeof agent !== "object") return [];
  if (!("tools" in agent)) return;
  return Array.isArray(agent.tools) && agent.tools.every(t => typeof t === "string") ? agent.tools : [];
}

export function agentToolPolicy(names: readonly string[] | undefined, readOnly: boolean) {
  const allowed = names && new Set(names);
  if (allowed?.has("shell")) allowed.add("job");
  const permits = (name: string): boolean => {
    if (readOnly && ["edit", "write", "rename"].includes(name)) return false;
    if (name === "web_search" && readOnly) return !!allowed?.has(name);
    if (name === FILE) return FILE_OPS.some(permits);
    return !allowed || allowed.has(name) || (allowed.has("all") && !allowed.has("-" + name));
  };
  return { permits, include: (tool: { name: string }) => permits(tool.name) };
}
