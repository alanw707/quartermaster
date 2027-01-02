export const BOT_NAMES = {
  quartermaster: "Quartermaster",
  implementer: "Implementer",
  researcher: "Researcher",
  "release-manager": "Release Manager",
  lookout: "Lookout",
  caretaker: "Caretaker",
  scribe: "Scribe",
} as const;
export type BuiltinBot = keyof typeof BOT_NAMES;
export type BotName = BuiltinBot | `custom-${string}`;
export const isBuiltin = (value: unknown): value is BuiltinBot => typeof value === "string" && Object.hasOwn(BOT_NAMES, value);
export const isBot = (value: unknown): value is BotName => isBuiltin(value) || (typeof value === "string" && /^custom-[a-z0-9]{12}$/.test(value));
export type BotCard = {
  id: BotName; label: string; description: string; persona: string;
  specialist: string; automatic: boolean; modified: boolean; agents: string[];
};
export type Library = { revision: number; bots: BotCard[] };
