import routingNote from "../bots/_routing.md" with { type: "text" };
import assignment from "../bots/_assignment.md" with { type: "text" };
import quartermaster from "../bots/quartermaster.md" with { type: "text" };
import lookout from "../bots/lookout.md" with { type: "text" };
import caretaker from "../bots/caretaker.md" with { type: "text" };
import scribe from "../bots/scribe.md" with { type: "text" };
import implementer from "../bots/implementer.md" with { type: "text" };
import researcher from "../bots/researcher.md" with { type: "text" };
import release from "../bots/release-manager.md" with { type: "text" };
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { qmHome } from "./paths.ts";
import { replaceFile, withFileLock } from "./file-update.ts";
import { parseFrontmatter } from "./skills.ts";
import { BOT_NAMES, isBot as validId, isBuiltin, type BotName, type BuiltinBot, type BotCard, type Library } from "./bot-names.ts";
import { botAgents } from "./agents/profiles.ts";
import { sha256 } from "./requests.ts";

const profiles = { quartermaster, lookout, caretaker, scribe, implementer, researcher, "release-manager": release };
const specialists = { quartermaster: "", lookout: "debugger", caretaker: "explorer", scribe: "editor", implementer: "developer", researcher: "researcher", "release-manager": "developer" };
export const BOT_TOOLS = ["read", "grep", "find", "ls", "definition", "references", "diagnostics", "result_search", "tasks", "delegate"];
const file = () => join(qmHome(), "bots.json");
type Entry = Omit<BotCard, "agents" | "modified">;
export class BotInputError extends Error {}
export class BotConflict extends BotInputError {}
function text(value: unknown, max: number, what: string) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0"))
    throw new BotInputError(`Enter ${what} (up to ${max} characters).`);
  return value.trim();
}
function entry(value: Partial<Entry>, id: BotName): Entry {
  const label = isBuiltin(id) ? BOT_NAMES[id] : text(value.label, 40, "a bot name");
  const description = text(value.description, 120, "a short description");
  const persona = text(value.persona, 8000, "a persona");
  if (/[\r\n]/.test(label + description)) throw new BotInputError("Keep the name and description on one line.");
  const specialist = isBuiltin(id) ? specialists[id] : value.specialist;
  if (specialist === undefined || (!isBuiltin(id) && !["explorer","developer","researcher","editor"].includes(specialist)))
    throw new BotInputError("Choose a worker role.");
  return { id, label, description, persona, specialist, automatic: id !== "quartermaster" && value.automatic === true };
}
function builtin(id: BuiltinBot): BotCard {
  const { fields, body } = parseFrontmatter(profiles[id]);
  if (fields.may !== "read, suggest" || !fields.agents || !body) throw Error("Invalid bot profile: " + id);
  return { id, label: BOT_NAMES[id], description: fields.description!, persona: body,
    specialist: specialists[id], automatic: id !== "quartermaster", modified: false,
    agents: fields.agents.split(",").map(s => s.trim()) };
}
export function library(): Library {
  const bots = (Object.keys(BOT_NAMES) as BuiltinBot[]).map(builtin);
  if (!existsSync(file())) return { revision: 0, bots };
  const stored = JSON.parse(readFileSync(file(), "utf8")) as { revision: number; entries: Entry[] };
  if (!Number.isSafeInteger(stored.revision) || !Array.isArray(stored.entries)) throw Error("Invalid bots.json");
  for (const item of stored.entries) {
    if (!validId(item.id)) throw Error("Invalid bot identifier");
    const saved = entry(item, item.id);
    const base = bots.find(b => b.id === item.id);
    if (base) Object.assign(base, saved, { modified: true });
    else bots.push({ ...saved, agents: [saved.specialist], modified: true });
  }
  return { revision: stored.revision, bots };
}
export function saveBot(input: Record<string, unknown>) {
  mkdirSync(qmHome(), { recursive: true });
  return withFileLock(file(), () => {
    const { revision, bots } = library();
    if (revision !== input.revision) throw new BotConflict("Bots changed in another window. Copy your edits and reload the library.");
    const current = bots.find(b => b.id === input.id);
    if (!current && input.id !== undefined) throw new BotInputError("Unknown bot.");
    const entries = bots.filter(b => b.modified && b !== current).map(b => entry(b, b.id));
    if (input.action === "reset") {
      if (!current || !isBuiltin(current.id)) throw new BotInputError("Only built-in bots can be reset.");
    } else if (input.action === "save") {
      const id = current?.id ?? `custom-${randomBytes(6).toString("hex")}` as BotName;
      const next = entry(input, id);
      if (bots.some(b => b !== current && b.label.toLowerCase() === next.label.toLowerCase()))
        throw new BotInputError("A bot with that name already exists.");
      if (!isBuiltin(id) && next.automatic && entries.filter(e => !isBuiltin(e.id) && e.automatic).length >= 8)
        throw new BotInputError("Eight custom bots are already available for automatic delegation. Turn one off first.");
      entries.push(next);
    } else throw new BotInputError("Unknown bot action.");
    replaceFile(file(), JSON.stringify({ revision: revision + 1, entries }, null, 2));
    return library();
  });
}

export function isBot(value: unknown): value is BotName {
  return isBuiltin(value) || (validId(value) && library().bots.some(b => b.id === value));
}

// Keep persona contents out of the lead record. A changed route must never silently
// substitute a different role or instructions for the one the conversation offered.
export function routeDigests(routes: BotCard[]) {
  return Object.fromEntries(routes.map(card => [card.id, sha256(JSON.stringify(card))]));
}
export function botProfile(name: BotName, recordedRoutes?: unknown) {
  const { bots } = library();
  const card = bots.find(b => b.id === name);
  if (!card) throw Error("Unknown bot: " + name);
  const routes = name === "quartermaster" ? bots.filter(b => b.automatic && b.id !== name &&
    (recordedRoutes === undefined || (recordedRoutes as Record<string,string>)?.[b.id] === sha256(JSON.stringify(b)))) : [];
  const routing = routes.length ? "\n\n" + routingNote.trim() : "";
  return { name, agents: card.agents, routes, persona: { name: `bots/${name}.md`, text: card.persona + routing,
    source: card.modified ? file() : "builtin", layer: card.modified ? "user" as const : "builtin" as const } };
}

// A bot assignment uses an existing worker's restricted tools and review path.
// Only the selected worker receives the full persona. It cannot delegate recursively.
export function botTeam(bot: ReturnType<typeof botProfile>, off: readonly string[]) {
  const team = botAgents(bot.agents, off);
  for (const card of bot.routes) {
    const base = team.agents.find(a => a.name === card.specialist);
    const name = "bot-" + card.id;
    if (!base || off.includes(name)) continue;
    const instructions = [card.persona, assignment.trim()].join("\n\n");
    team.agents.push({ ...base, name, instructions, botRoute: true, description: isBuiltin(card.id) ? card.description : card.label + " — " + card.description,
      hash: sha256(instructions), layer: card.modified ? "user" : "builtin", source: card.modified ? file() : "builtin" });
  }
  return team;
}
