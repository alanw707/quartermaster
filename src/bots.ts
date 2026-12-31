import quartermaster from "../bots/quartermaster.md" with { type: "text" };
import lookout from "../bots/lookout.md" with { type: "text" };
import caretaker from "../bots/caretaker.md" with { type: "text" };
import scribe from "../bots/scribe.md" with { type: "text" };
import { parseFrontmatter } from "./skills.ts";

const profiles = { quartermaster, lookout, caretaker, scribe };
export { isBot } from "./bot-names.ts";
import type { BotName } from "./bot-names.ts";

/** Only built-ins can define a bot. A workspace must not replace its delegation policy. */
export function botProfile(name: BotName) {
  const { fields, body } = parseFrontmatter(profiles[name]);
  const agents = fields.agents?.split(",").map(s => s.trim()).filter(Boolean);
  if (fields.may !== "read, suggest" || !agents?.length || !body) throw new Error(`Invalid bot profile: ${name}`);
  return { name, agents, persona: { name: `bots/${name}.md`, text: body, source: "builtin", layer: "builtin" as const } };
}

export const BOT_TOOLS = ["read", "grep", "find", "ls", "definition", "references", "diagnostics", "result_search", "tasks", "delegate"];
