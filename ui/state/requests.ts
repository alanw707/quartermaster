/** A session's requests as the core lists them (`GET /api/sessions/:id/requests`), and the words for a request's parts: shared by the Inspector, Usage and the session views, apart from their views so those can load on demand. */
export const requestsPath = (id: string, n?: number) => `/api/sessions/${encodeURIComponent(id)}/requests${n === undefined ? "" : `/${n}`}`;

/** What `GET .../requests` gives: the requests, each turn's opening message, and the context limit. */
export type RequestList = { requests: any[]; turns: { turn: number; message: string | null }[]; limit: { tokens: number | null } };

const PART_LABELS: Record<string, string> = {
  system_prompt: "System prompt",
  base_instructions: "Base instructions",
  persona: "Persona",
  startup_memory: "Startup memory",
  recalled_memory: "Recalled memory",
  instruction_file: "Instruction files",
  skills_heading: "Skills heading",
  skills_catalogue: "Skills catalogue",
  always_on_heading: "Always-on skills heading",
  always_on_skill: "Always-on skill (loaded body)",
  invoked_skill: "Invoked skill (sent expansion)",
  mcp_definitions: "MCP tool definitions",
  mcp_call: "MCP calls",
  mcp_result: "MCP results",
  tool_definitions: "Tool definitions",
  user_message: "User message",
  model_reply: "Model reply",
  tool_result: "Tool result",
};
export const partLabel = (category: string) => PART_LABELS[category] ?? category;
/** The same inside a sentence. */
export const partWords = (category: string) => partLabel(category).replace(/^[A-Z](?=[a-z])/, (first) => first.toLowerCase());

/** Folder instructions come from the session folder or one of its ancestors. */
export function instructionLabel(source: string, cwd?: string): string {
  const file = source.replaceAll("\\", "/");
  const name = file.slice(file.lastIndexOf("/") + 1);
  if (!cwd || !file.includes("/")) return name;
  const folder = file.slice(0, -name.length);
  const project = cwd.replaceAll("\\", "/").replace(/\/?$/, "/");
  if (folder === project) return `${name} · Project`;
  if (project.startsWith(folder)) return `${name} · Parent (${folder.split("/").at(-2) || "/"})`;
  return `${name} · Global`;
}
