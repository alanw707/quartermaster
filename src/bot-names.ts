export const BOT_NAMES = {
  quartermaster: "Quartermaster",
  lookout: "Lookout",
  caretaker: "Caretaker",
  scribe: "Scribe",
} as const;
export type BotName = keyof typeof BOT_NAMES;
export const isBot = (value: unknown): value is BotName => typeof value === "string" && Object.hasOwn(BOT_NAMES, value);
