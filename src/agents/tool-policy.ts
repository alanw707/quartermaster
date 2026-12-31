import { FILE, FILE_OPS } from "../tools/file-op.ts";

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
