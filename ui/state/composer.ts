/**
 * The composer's reading of its text (ticket 10): the slash command typed,
 * and what is being completed at the caret, `@` a path in the session's
 * folder or `/` a command. No JSX; `components/composer.tsx` renders it.
 */

/** A slash command as `GET /api/sessions/:id/commands` gives it (`SlashCommand` in src/serve/composer-api.ts). */
export type SlashCommand = {
  name: string;
  description: string;
  /** What follows the name, if anything. */
  argument?: string;
  /** Running it starts a turn: the composer shows one running at once. */
  startsTurn: boolean;
  /** It may run while a turn runs; otherwise it waits, as Send does. */
  whileBusy: boolean;
  /** Running it sends the developer's message (a skill): the page shows what was typed, as Send does. */
  sendsMessage?: boolean;
  /** A skill whose body the session's system prompt already holds (`skills.alwaysOn`). */
  alwaysOn?: true;
};

/**
 * The command a message names, when it starts with `/word` (letters, digits,
 * `-`, `_`): its name and what follows. `/usr/bin is gone` names none, so it
 * goes as a message.
 */
export function commandIn(text: string): { name: string; argument?: string } | undefined {
  const match = /^\/([A-Za-z][\w-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return undefined;
  const argument = match[2]?.trim();
  return { name: match[1]!, ...(argument ? { argument } : {}) };
}

/** What is being completed at the caret: the text from `from` to the caret is replaced by the choice. */
export type Completing = { kind: "file" | "command"; query: string; from: number };

/**
 * What the caret is completing in `text`, if anything:
 * - a command while the text so far is `/` and a name, with nothing after it;
 * - a path after an `@` that starts the text or follows a space, up to the caret.
 */
export function completingAt(text: string, caret: number): Completing | undefined {
  const before = text.slice(0, caret);
  const command = /^\/([\w-]*)$/.exec(before);
  if (command) return { kind: "command", query: command[1]!, from: 0 };
  const file = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (file) return { kind: "file", query: file[1]!, from: caret - file[1]!.length - 1 };
  return undefined;
}

/** One choice in a completion menu. */
export type Choice = {
  /** Shown, and what the menu's option is named. */
  label: string;
  /** Shown beside it. */
  detail?: string;
  /** Put in place of what is being completed. */
  insert: string;
  /** Completing goes on after it (a folder: its entries next). */
  more?: boolean;
};

/** The commands offered for a typed `/query`, in the core's order. */
export function commandChoices(commands: SlashCommand[], query: string): Choice[] {
  const wanted = query.toLowerCase();
  return commands
    .filter((c) => c.name.toLowerCase().startsWith(wanted))
    .map((c) => ({
      label: `/${c.name}`,
      // A skill whose body the session already holds says so (issue #101); running it still sends it.
      detail: `${c.alwaysOn ? "Always on · " : ""}${c.argument ? `${c.argument} — ${c.description}` : c.description}`,
      insert: c.argument ? `/${c.name} ` : `/${c.name}`,
    }));
}

/** Paths as `GET /api/sessions/:id/files` gives them, as choices: the mention stays `@path`, the text sent. */
export function fileChoices(files: string[]): Choice[] {
  return files.map((path) => (path.endsWith("/") ? { label: path, insert: `@${path}`, more: true } : { label: path, insert: `@${path} ` }));
}
